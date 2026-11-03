import { and, eq, gte, lte } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { scannedMailboxes } from "./ingest";
import { getSetting, setSetting } from "@/lib/settings";
import { env } from "@/lib/env";
import { locate, placeOf, type Whereabouts, type Flight } from "@/lib/location";

// Keeps "where is Earl" up to date: from his flights (his Google Calendar and the flights EBM OS found
// in his email), unless he picked a city by hand. Every page and the brief then use his local time.

const setZone = (w: Whereabouts) => { (globalThis as { __ebmZone?: string }).__ebmZone = w.zone; };

export async function loadWhereabouts(): Promise<Whereabouts | null> {
  const w = await currentWhereabouts();
  if (w) setZone(w);
  return w;
}

export async function currentWhereabouts(): Promise<Whereabouts | null> {
  const manual = await getSetting<Whereabouts & { until: string }>("earl:where:manual");
  if (manual && Date.parse(manual.until) > Date.now()) return manual;
  return getSetting<Whereabouts>("earl:where");
}

export async function updateWhereabouts(now = new Date()): Promise<Whereabouts> {
  const flights: Flight[] = [];
  const from = new Date(now.getTime() - 30 * 86_400_000);
  const box = scannedMailboxes(await listConnections("google"))[0];
  if (box) {
    for (const e of await google.listEvents(box.id, "primary", from, new Date(now.getTime() + 86_400_000))) {
      if (!e.start.dateTime) continue;
      flights.push({ title: e.summary ?? "", start: new Date(e.start.dateTime), end: e.end?.dateTime ? new Date(e.end.dateTime) : null });
    }
  }
  const db = await getDb();
  for (const i of await db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.kind, "travel"), gte(schema.scheduleItems.startAt, from), lte(schema.scheduleItems.startAt, now)))) {
    if (!i.allDay) flights.push({ title: i.title, start: i.startAt, end: i.endAt });
  }
  const w = locate(flights, now, env.homeZone);
  const prev = await getSetting<Whereabouts>("earl:where");
  // Keep the last known city if no flight is found (better than jumping back to his base).
  const keep = w.source === "home" && prev ? prev : w;
  await setSetting("earl:where", keep);
  const shown = (await currentWhereabouts()) ?? keep;
  setZone(shown);
  return shown;
}

// Earl says where he is (e.g. a drive, a train, a flight not in his calendar). Lasts 7 days.
export async function setWhereaboutsManual(zone: string) {
  const until = new Date(Date.now() + 7 * 86_400_000).toISOString();
  if (!zone) { await setSetting("earl:where:manual", null); return updateWhereabouts(); }
  const w = { zone, place: placeOf("", zone), code: null, since: new Date().toISOString(), source: "manual" as const, until };
  await setSetting("earl:where:manual", w);
  setZone(w);
  return w;
}
