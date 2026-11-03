import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import * as google from "@/connectors/google";
import { listConnections } from "@/connectors/vault";
import { scannedMailboxes } from "./ingest";
import { getSetting, setSetting, withLease } from "@/lib/settings";
import { log } from "@/lib/activity";
import { env } from "@/lib/env";
import { ymdInZone, addDaysYmd } from "@/lib/verify";
import { readXlsx } from "@/lib/xlsx";
import { parseCars, partState, carState, partName, lc, RANK, type Car, type PartState } from "@/lib/fleet";

// Fleet compliance. Reads the team's own vehicle data sheet (read only; the team keeps editing it as
// they do now), works out what is expired or about to expire, and puts each expiry in the EBM OS
// calendar (never his Google Calendar). Runs every 3 hours, so an edit shows up the same day.

export const DEFAULT_SHEET = "1HRQ0ukgIRtwe2fZB3QBd7c0ZfSKANoEMO2H4c0OSu8g"; // EBM_Asia_VehicleData_Master

export type FleetSnapshot = { at: string; sheetId: string; sheetName: string; modifiedTime: string; modifiedBy: string | null; cars: Car[] };

export async function syncFleet(): Promise<{ cars: number; calendar: number } | null> {
  const run = await withLease("fleet", 2 * 60_000, async () => {
    const conn = scannedMailboxes(await listConnections("google"))[0];
    if (!conn) return { cars: 0, calendar: 0 };
    const sheetId = (await getSetting<string>("fleet:sheet")) ?? DEFAULT_SHEET;
    const file = await google.driveFile(conn.id, sheetId);
    const prev = await getSetting<FleetSnapshot>("fleet:snapshot");
    let cars = prev?.cars ?? [];
    if (!prev || prev.modifiedTime !== file.modifiedTime || prev.sheetId !== sheetId) {
      cars = parseCars(readXlsx(await google.driveDownload(conn.id, file)));
      if (!cars.length) throw new Error("the vehicle data sheet had no tabs");
    }
    const snap: FleetSnapshot = { at: new Date().toISOString(), sheetId, sheetName: file.name, modifiedTime: file.modifiedTime, modifiedBy: file.lastModifyingUser?.displayName ?? file.lastModifyingUser?.emailAddress ?? null, cars };
    await setSetting("fleet:snapshot", snap);
    const calendar = await syncCalendarItems(snap);
    await syncExpiryTasks(snap);
    if (!prev || prev.modifiedTime !== file.modifiedTime) await log("system", "fleet.sync", { cars: cars.length, modified: file.modifiedTime });
    return { cars: cars.length, calendar };
  });
  return run.ran ? run.result ?? null : null;
}

const sheetUrl = (id: string, tab?: string) => `https://docs.google.com/spreadsheets/d/${id}/edit${tab ? `#gid=0&search=${encodeURIComponent(tab)}` : ""}`;

// One all-day calendar entry per expiry in the next 12 months. Entries for dates that changed in the
// sheet are replaced, so the calendar always matches the sheet.
async function syncCalendarItems(snap: FleetSnapshot): Promise<number> {
  const db = await getDb();
  const today = ymdInZone(new Date(), env.timezone);
  const horizon = addDaysYmd(today, 365);
  const wanted: { fp: string; title: string; date: string }[] = [];
  for (const c of snap.cars) for (const p of c.parts) if (p.required && p.expiry && p.expiry >= today && p.expiry <= horizon) wanted.push({ fp: `fleet:${c.tab}:${p.part}:${p.expiry}`, title: `${c.tab}: ${lc(partName(p.part))} expires`, date: p.expiry });
  const fps = wanted.map((w) => w.fp);
  await db.delete(schema.scheduleItems).where(and(eq(schema.scheduleItems.source, "fleet"), fps.length ? notInArray(schema.scheduleItems.fingerprint, fps) : undefined));
  for (const w of wanted) {
    await db
      .insert(schema.scheduleItems)
      .values({ id: randomUUID(), emailId: "fleet", connectionId: "fleet", title: w.title, kind: "deadline", startAt: new Date(w.date + "T00:00:00Z"), endAt: null, allDay: true, timezone: "UTC", sourceName: snap.sheetName, sourceQuote: "", sourceLink: sheetUrl(snap.sheetId), confidence: 100, fingerprint: w.fp, status: "added", source: "fleet", confirmedAt: new Date() })
      .onConflictDoNothing();
  }
  return wanted.length;
}

export type FleetIssue = { car: string; part: string; state: PartState; expiry: string | null };

// Everything that needs a person: expired, due within 60 days, or missing from the sheet.
export async function fleetStatus(now = new Date()) {
  const snap = await getSetting<FleetSnapshot>("fleet:snapshot");
  if (!snap) return null;
  const today = ymdInZone(now, env.timezone);
  const cars = snap.cars.map((c) => ({
    car: c,
    state: carState(c, today),
    parts: c.parts.filter((p) => p.required || p.expiry).map((p) => ({ ...p, name: partName(p.part), state: partState(p, today) })).sort((a, b) => RANK[a.state] - RANK[b.state]),
  }));
  const issues: FleetIssue[] = cars.flatMap((x) => x.parts.filter((p) => ["expired", "due30", "due60"].includes(p.state)).map((p) => ({ car: x.car.tab, part: p.name, state: p.state, expiry: p.expiry })));
  // Sheet problems worth telling the team about.
  const problems: string[] = [];
  for (const x of cars) if (x.car.empty) problems.push(`${x.car.tab}: the tab is empty`);
  const byFin = new Map<string, string[]>();
  for (const x of cars) if (x.car.fin) byFin.set(x.car.fin.replace(/\s+/g, ""), [...(byFin.get(x.car.fin.replace(/\s+/g, "")) ?? []), x.car.tab]);
  for (const [fin, tabs] of byFin) if (tabs.length > 1) problems.push(`${tabs.join(" and ")} show the same chassis number (${fin})`);
  for (const x of cars) {
    const missing = x.parts.filter((p) => p.state === "missing").map((p) => p.name);
    if (missing.length && !x.car.empty) problems.push(`${x.car.tab}: no expiry date for ${missing.join(", ").toLowerCase()}`);
  }
  return { snap, today, cars: cars.sort((a, b) => RANK[a.state] - RANK[b.state]), issues, problems };
}

// Every expired part, and every part expiring in the next 60 days, is a team task for whoever renews
// parts (Andrew unless Earl picks someone else). It shows in Team tasks and in the chase message, and
// it closes by itself when the sheet shows a new, later date: the sheet is the proof it was done.
export async function renewalOwner(): Promise<string> {
  return (await getSetting<string>("expiry:owner")) ?? "andrew@earlbambermotorsport.com";
}

export async function syncExpiryTasks(snap: FleetSnapshot, now = new Date()) {
  const db = await getDb();
  const today = ymdInZone(now, env.timezone);
  const owner = await renewalOwner();
  const current = new Map<string, { expiry: string | null; state: PartState }>();
  for (const c of snap.cars) for (const p of c.parts) if (p.required) current.set(`${c.tab}|${p.part}`, { expiry: p.expiry, state: partState(p, today) });

  // Close what was renewed.
  const open = await db.select().from(schema.asks).where(and(eq(schema.asks.source, "expiry"), inArray(schema.asks.status, ["waiting", "replied"])));
  for (const t of open) {
    const m = t.meta;
    if (!m) continue;
    if (m.kind === "expiry") {
      const cur = current.get(`${m.tab}|${m.part}`);
      if (cur?.expiry && cur.expiry > m.expiry && !["expired"].includes(cur.state)) {
        await db.update(schema.asks).set({ status: "done", closedAt: now, repliedAt: now, replyFrom: "sheet", replySnippet: `The sheet now says ${lc(partName(m.part))} is valid until ${cur.expiry}` }).where(eq(schema.asks.id, t.id));
      }
    }
  }
  // Open what needs renewing.
  for (const c of snap.cars) {
    for (const p of c.parts) {
      if (!p.required || !p.expiry) continue;
      const st = partState(p, today);
      if (!["expired", "due30", "due60"].includes(st)) continue;
      await db
        .insert(schema.asks)
        .values({ id: randomUUID(), source: "expiry", subject: "Expiry", person: owner, people: [owner], what: `${c.tab}: renew ${lc(partName(p.part))}`, dueDate: st === "expired" ? today : p.expiry, askedAt: now, fingerprint: `expiry:${c.tab}:${p.part}:${p.expiry}`, meta: { kind: "expiry", tab: c.tab, part: p.part, expiry: p.expiry } })
        .onConflictDoNothing();
    }
  }
}

export async function setRenewalOwner(email: string) {
  const db = await getDb();
  await setSetting("expiry:owner", email.toLowerCase());
  await db.update(schema.asks).set({ person: email.toLowerCase(), people: [email.toLowerCase()] }).where(and(eq(schema.asks.source, "expiry"), inArray(schema.asks.status, ["waiting", "replied"])));
  await log("earl", "expiry.owner", { email });
}

export async function expiryTasks() {
  const db = await getDb();
  return db.select().from(schema.asks).where(and(eq(schema.asks.source, "expiry"), sql`${schema.asks.status} in ('waiting','replied') or (${schema.asks.source} = 'expiry' and ${schema.asks.closedAt} > now() - interval '30 days')`));
}
