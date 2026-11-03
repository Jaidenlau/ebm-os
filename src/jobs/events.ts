import { and, asc, eq, gte, inArray, ne } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import type { EventCar, EventCrew } from "@/db/schema";
import { getSetting } from "@/lib/settings";
import { log } from "@/lib/activity";
import { env } from "@/lib/env";
import { ymdInZone, addDaysYmd } from "@/lib/verify";
import { carCheck, type CarCheck } from "@/lib/fleet";
import type { FleetSnapshot } from "./fleet";

// Events: race weekends and tests. For each one, which cars go (and who drives), who goes, and whether
// every car is legal on the day. A car with a part that has expired (or runs out during the event)
// turns the event red everywhere: here, Coming up, the brief.

export type EventRow = typeof schema.events.$inferSelect;
export type CheckedEvent = EventRow & { checks: CarCheck[]; blocked: number; warned: number; daysAway: number };

export async function listEvents(opts: { fromDays?: number } = {}): Promise<CheckedEvent[]> {
  const db = await getDb();
  const today = ymdInZone(new Date(), env.timezone);
  const rows = await db
    .select()
    .from(schema.events)
    .where(and(gte(schema.events.endDate, addDaysYmd(today, -(opts.fromDays ?? 30))), ne(schema.events.status, "cancelled")))
    .orderBy(asc(schema.events.startDate));
  const snap = await getSetting<FleetSnapshot>("fleet:snapshot");
  return rows.map((e) => {
    const checks = e.cars.map((c) => carCheck(snap?.cars.find((x) => x.tab === c.tab), c.tab, e.startDate, e.endDate));
    return { ...e, checks, blocked: checks.filter((c) => !c.ok).length, warned: checks.filter((c) => c.ok && c.warnings.length).length, daysAway: Math.round((Date.parse(e.startDate) - Date.parse(today)) / 86_400_000) };
  });
}

export type EventInput = { id?: string; name: string; series?: string | null; venue?: string | null; startDate: string; endDate?: string | null; cars?: EventCar[]; crew?: EventCrew[]; notes?: string | null; status?: string };

export async function saveEvent(input: EventInput): Promise<string> {
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new Error("Give the event a name");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate)) throw new Error("Pick a start date");
  const end = input.endDate && /^\d{4}-\d{2}-\d{2}$/.test(input.endDate) && input.endDate >= input.startDate ? input.endDate : input.startDate;
  const values = {
    name,
    series: input.series?.trim() || null,
    venue: input.venue?.trim() || null,
    startDate: input.startDate,
    endDate: end,
    cars: (input.cars ?? []).filter((c) => c.tab).map((c) => ({ tab: c.tab, driver: c.driver?.trim() || null })),
    crew: (input.crew ?? []).filter((c) => c.email || c.name).map((c) => ({ email: c.email.toLowerCase(), name: c.name, role: c.role?.trim() || null })),
    notes: input.notes?.trim() || null,
    status: ["planned", "confirmed", "cancelled"].includes(input.status ?? "") ? input.status! : "planned",
    updatedAt: new Date(),
  };
  const db = await getDb();
  if (input.id) {
    await db.update(schema.events).set(values).where(eq(schema.events.id, input.id));
    await log("earl", "event.update", { id: input.id, name });
    return input.id;
  }
  const id = randomUUID();
  await db.insert(schema.events).values({ id, ...values });
  await log("earl", "event.add", { id, name });
  return id;
}

export async function deleteEvent(id: string) {
  const db = await getDb();
  await db.update(schema.events).set({ status: "cancelled", updatedAt: new Date() }).where(eq(schema.events.id, id));
  await log("earl", "event.cancel", { id });
}

// Race weekends already in his calendar from email (session timetables), not yet made into events.
export async function suggestedEvents(existing: EventRow[]) {
  const db = await getDb();
  const today = ymdInZone(new Date(), env.timezone);
  const items = await db
    .select({ title: schema.scheduleItems.title, startAt: schema.scheduleItems.startAt, timezone: schema.scheduleItems.timezone, location: schema.scheduleItems.location, emailId: schema.scheduleItems.emailId })
    .from(schema.scheduleItems)
    .where(and(eq(schema.scheduleItems.kind, "session"), inArray(schema.scheduleItems.status, ["new", "added", "duplicate"]), gte(schema.scheduleItems.startAt, new Date(Date.now() - 86_400_000))));
  const ids = [...new Set(items.map((i) => i.emailId))];
  const mails = ids.length ? await db.select({ id: schema.emails.id, subject: schema.emails.subject }).from(schema.emails).where(inArray(schema.emails.id, ids)) : [];
  const subj = new Map(mails.map((m) => [m.id, m.subject]));
  const groups = new Map<string, { name: string; start: string; end: string; venue: string | null; sessions: number }>();
  for (const i of items) {
    const day = ymdInZone(i.startAt, i.timezone);
    if (day < today) continue;
    const key = i.emailId;
    const g = groups.get(key);
    if (!g) groups.set(key, { name: (subj.get(i.emailId) ?? i.title).replace(/^(re|fwd?|fw|aw|wg):\s*/gi, "").slice(0, 80), start: day, end: day, venue: i.location, sessions: 1 });
    else { g.start = day < g.start ? day : g.start; g.end = day > g.end ? day : g.end; g.sessions++; g.venue ??= i.location; }
  }
  const overlaps = (s: string, e: string) => existing.some((x) => x.startDate <= e && x.endDate >= s);
  return [...groups.values()].filter((g) => g.sessions >= 2 && !overlaps(g.start, g.end)).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 6);
}
