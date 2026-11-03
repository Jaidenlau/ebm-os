// The calendar page. Everything EBM OS found lives in OUR database; his Google Calendar is only read
// (never written), so he also sees his own events in the same view.
// GET  ?from=&to=                            events in the window
// POST {title,start,end,allDay}              add an event (ours)
// PATCH {id,start?,end?,allDay?,title?,confirm?}   move, resize, rename, or confirm it's right (ours)
// DELETE {id}                                remove (ours)
import { verify } from "@/lib/crypto";
import { cookies } from "next/headers";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { scannedMailboxes } from "@/jobs/ingest";
import { env } from "@/lib/env";
import { log } from "@/lib/activity";
import { ymdInZone } from "@/lib/verify";

export const dynamic = "force-dynamic";
const SHOWN = ["new", "added", "duplicate", "failed"];

async function signedIn() {
  const c = await cookies();
  return verify(c.get("ebm_session")?.value) === "earl";
}
const bad = (msg: string, status = 400) => Response.json({ error: msg }, { status });

export type CalEvent = {
  id: string;
  title: string;
  start: string;
  end?: string;
  allDay: boolean;
  backgroundColor: string;
  borderColor: string;
  editable: boolean;
  extendedProps: {
    mine: boolean;
    kind?: string;
    location?: string;
    link?: string;
    emailSubject?: string;
    emailFrom?: string;
    sourceName?: string;
    quote?: string;
    confidence?: number;
    confirmed?: boolean;
    timezone?: string;
    inOwnCalendar?: boolean;
    manual?: boolean;
  };
};

export async function GET(req: Request) {
  if (!(await signedIn())) return bad("not signed in", 401);
  const u = new URL(req.url);
  const from = new Date(u.searchParams.get("from") ?? Date.now() - 30 * 86_400_000);
  const to = new Date(u.searchParams.get("to") ?? Date.now() + 60 * 86_400_000);
  const db = await getDb();

  const items = await db
    .select()
    .from(schema.scheduleItems)
    .where(and(inArray(schema.scheduleItems.status, SHOWN), gte(schema.scheduleItems.startAt, new Date(from.getTime() - 2 * 86_400_000)), lte(schema.scheduleItems.startAt, to)));
  const ticked = new Set((await db.select({ key: schema.ticks.key }).from(schema.ticks)).map((t) => t.key));
  const ids = [...new Set(items.map((i) => i.emailId))].filter((x) => x && x !== "manual" && x !== "fleet");
  const mails = ids.length ? await db.select().from(schema.emails).where(inArray(schema.emails.id, ids)) : [];
  const byId = new Map(mails.map((m) => [m.id, m]));

  const ours: CalEvent[] = items.map((i) => {
    const m = byId.get(i.emailId);
    const allDayEnd = i.allDay ? ymdInZone(i.endAt ?? i.startAt, i.timezone) : null;
    return {
      id: i.id,
      title: `${i.confidence < 80 && !i.confirmedAt ? "(check) " : ""}${i.title}`,
      start: i.allDay ? ymdInZone(i.startAt, i.timezone) : i.startAt.toISOString(),
      end: i.allDay ? nextDay(allDayEnd!) : (i.endAt ?? new Date(i.startAt.getTime() + 3600_000)).toISOString(),
      allDay: i.allDay,
      backgroundColor: i.source === "fleet" ? "#dc2626" : i.confirmedAt ? "#e8650f" : "#FF741F",
      borderColor: i.source === "fleet" ? "#dc2626" : i.confirmedAt ? "#e8650f" : "#FF741F",
      editable: true,
      extendedProps: {
        mine: true,
        kind: i.kind,
        location: i.location ?? "",
        link: i.sourceLink || undefined,
        emailSubject: m?.subject ?? (i.source === "manual" ? "Added by you" : i.source === "fleet" ? "Vehicle data sheet" : ""),
        emailFrom: (m?.from ?? "").replace(/<.*>/, "").replace(/"/g, "").trim(),
        sourceName: i.sourceName,
        quote: i.sourceQuote,
        confidence: i.confidence,
        confirmed: !!i.confirmedAt,
        timezone: i.timezone,
        inOwnCalendar: i.status === "duplicate",
        manual: i.source === "manual",
        layer: i.source === "fleet" ? "expiry" : "ebm",
        tickKey: `item:${i.id}`,
        done: ticked.has(`item:${i.id}`),
      },
    };
  });

  // His own Google events, read only, so the picture is complete.
  let own: CalEvent[] = [];
  const box = scannedMailboxes(await listConnections("google"))[0];
  if (box) {
    try {
      const ev = await google.listEvents(box.id, "primary", from, to);
      own = ev.map((e) => ({
        id: `g:${e.id}`,
        title: e.summary ?? "(no title)",
        start: e.start.dateTime ?? e.start.date!,
        end: e.end.dateTime ?? e.end.date,
        allDay: !e.start.dateTime,
        backgroundColor: "#3b82f6",
        borderColor: "#3b82f6",
        editable: false,
        extendedProps: { mine: false, location: e.location ?? "", link: e.htmlLink, layer: "google", tickKey: `gcal:${e.id}`, done: ticked.has(`gcal:${e.id}`) },
      }));
    } catch (e) {
      console.error("[cal] could not read his Google calendar:", (e as Error).message.slice(0, 200));
    }
  }
  // Events (race weekends) as a purple band across their days.
  const { listEvents } = await import("@/jobs/events");
  const evs = (await listEvents({ fromDays: 60 }).catch(() => [])).filter((e) => e.endDate >= from.toISOString().slice(0, 10) && e.startDate <= to.toISOString().slice(0, 10));
  const bands: CalEvent[] = evs.map((e) => ({
    id: `e:${e.id}`,
    title: `${e.blocked ? "⚠ " : ""}${e.name}${e.blocked ? `: ${e.blocked} car${e.blocked > 1 ? "s" : ""} can't race` : ""}`,
    start: e.startDate,
    end: nextDay(e.endDate),
    allDay: true,
    backgroundColor: e.blocked ? "#dc2626" : "#7c3aed",
    borderColor: e.blocked ? "#dc2626" : "#7c3aed",
    editable: false,
    extendedProps: { mine: false, location: e.venue ?? "", link: "/events", layer: "events", tickKey: `item:ev-${e.id}`, done: ticked.has(`item:ev-${e.id}`) },
  }));
  return Response.json([...ours, ...own, ...bands]);
}

function nextDay(ymd: string) {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

type Body = { id?: string; title?: string; start?: string; end?: string; allDay?: boolean; confirm?: boolean };

// FullCalendar sends all-day dates as "YYYY-MM-DD" (end exclusive) and timed ones as ISO instants.
function range(b: Body) {
  if (!b.start) throw new Error("start required");
  if (b.allDay) {
    const start = new Date(b.start.slice(0, 10) + "T00:00:00Z");
    const endEx = b.end ? new Date(b.end.slice(0, 10) + "T00:00:00Z") : new Date(start.getTime() + 86_400_000);
    const end = new Date(endEx.getTime() - 86_400_000); // last day, inclusive
    return { startAt: start, endAt: end > start ? end : null, allDay: true, timezone: "UTC" };
  }
  const start = new Date(b.start);
  const end = b.end ? new Date(b.end) : new Date(start.getTime() + 3600_000);
  return { startAt: start, endAt: end, allDay: false, timezone: env.timezone };
}

export async function POST(req: Request) {
  if (!(await signedIn())) return bad("not signed in", 401);
  const b = (await req.json()) as Body;
  if (!b.title?.trim()) return bad("title required");
  const db = await getDb();
  const id = randomUUID();
  const r = range(b);
  await db.insert(schema.scheduleItems).values({
    id,
    emailId: "manual",
    connectionId: "manual",
    title: b.title.trim(),
    kind: "other",
    ...r,
    sourceName: "added by you",
    sourceQuote: "",
    sourceLink: "",
    confidence: 100,
    fingerprint: `manual:${id}`,
    status: "added",
    source: "manual",
    confirmedAt: new Date(),
  });
  await log("earl", "calendar.add", { id, title: b.title, start: b.start });
  return Response.json({ ok: true, id });
}

export async function PATCH(req: Request) {
  if (!(await signedIn())) return bad("not signed in", 401);
  const b = (await req.json()) as Body;
  if (!b.id) return bad("id required");
  const db = await getDb();
  const set: Partial<typeof schema.scheduleItems.$inferInsert> = {};
  if (b.start) Object.assign(set, range(b));
  if (b.title?.trim()) set.title = b.title.trim();
  if (b.confirm) set.confirmedAt = new Date();
  if (b.start || b.confirm) set.confirmedAt = new Date(); // moving it by hand counts as confirming it
  await db.update(schema.scheduleItems).set(set).where(eq(schema.scheduleItems.id, b.id));
  await log("earl", b.confirm ? "calendar.confirm" : "calendar.move", { id: b.id, start: b.start });
  return Response.json({ ok: true });
}

export async function DELETE(req: Request) {
  if (!(await signedIn())) return bad("not signed in", 401);
  const b = (await req.json()) as Body;
  if (!b.id) return bad("id required");
  const db = await getDb();
  await db.update(schema.scheduleItems).set({ status: "removed", decidedAt: new Date() }).where(eq(schema.scheduleItems.id, b.id));
  await log("earl", "calendar.delete", { id: b.id });
  return Response.json({ ok: true });
}
