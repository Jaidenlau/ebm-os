import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import * as google from "@/connectors/google";
import { listConnections } from "@/connectors/vault";
import { scannedMailboxes } from "./ingest";
import { getSetting, setSetting, withLease } from "@/lib/settings";
import { ymdInZone, addDaysYmd, similarity, flightNumbers } from "@/lib/verify";
import { opsAlert } from "@/lib/alerts";
import { log } from "@/lib/activity";
import { env } from "@/lib/env";

// Puts found dates straight into a separate "EBM OS" calendar in the principal's Google account.
// Separate calendar = his own events are never touched, it has its own colour, and the whole
// thing can be hidden or removed in one click.
// Safety:
// - Writes only happen where ALLOW_CALENDAR_WRITES=true (production). Dev never writes.
// - Each event carries our fingerprint, so a retry or a second copy of the system never duplicates.
// - Anything already in his own calendar is skipped (marked duplicate), not added twice.

type Item = typeof schema.scheduleItems.$inferSelect;
const CAL_NAME = "EBM OS";
const MAX_ATTEMPTS = 3;

export function writesEnabled() {
  return process.env.ALLOW_CALENDAR_WRITES === "true";
}

export async function ensureEbmCalendar(connectionId: string): Promise<string> {
  const key = `cal:${connectionId}`;
  const saved = await getSetting<{ id: string }>(key);
  if (saved?.id) {
    try {
      await google.getCalendar(connectionId, saved.id);
      return saved.id;
    } catch {
      // deleted by hand: fall through and find or recreate
    }
  }
  const existing = (await google.listCalendars(connectionId)).find((c) => c.summary === CAL_NAME && c.accessRole === "owner");
  const id = existing?.id ?? (await google.createCalendar(connectionId, CAL_NAME, env.timezone, "Dates EBM OS found in your email and documents. Delete anything that's wrong.")).id;
  await setSetting(key, { id });
  return id;
}

const MIN_BY_KIND: Record<string, number> = { travel: 30, deadline: 30, session: 60, meeting: 60, other: 60 };

// Pure: the Google Calendar event for an item. All-day dates are computed in the item's own
// timezone (computing them in UTC puts Asian dates one day early).
export function eventPayload(it: Item, email: { subject: string; from: string } | null): google.CalendarEventInput {
  const title = `${it.confidence < 80 ? "(check) " : ""}${it.title}`;
  const description = [
    email ? `From: ${email.subject} (${email.from.replace(/<.*>/, "").trim()})` : null,
    `"${it.sourceQuote}"`,
    it.sourceName !== "email body" ? `In: ${it.sourceName}` : null,
    `Open the email: ${it.sourceLink}`,
    "",
    it.confidence < 80 ? "Marked (check) because part of the date or time was not stated directly. Worth a look." : null,
    "Added by EBM OS. Delete this event if it's wrong.",
  ]
    .filter((x) => x !== null)
    .join("\n");
  let start: google.CalendarEventInput["start"];
  let end: google.CalendarEventInput["end"];
  if (it.allDay) {
    const s = ymdInZone(it.startAt, it.timezone);
    const e = it.endAt ? ymdInZone(it.endAt, it.timezone) : s;
    start = { date: s };
    end = { date: addDaysYmd(e < s ? s : e, 1) }; // Google's all-day end is exclusive
  } else {
    const endAt = it.endAt && it.endAt > it.startAt ? it.endAt : new Date(it.startAt.getTime() + (MIN_BY_KIND[it.kind] ?? 60) * 60_000);
    start = { dateTime: it.startAt.toISOString(), timeZone: it.timezone };
    end = { dateTime: endAt.toISOString(), timeZone: it.endTimezone ?? it.timezone };
  }
  return { summary: title, description, location: it.location ?? undefined, start, end, extendedProperties: { private: { ebmKey: it.fingerprint } } };
}

// Pure: is this item already in his own calendar?
export function findDuplicate(it: Pick<Item, "title" | "kind" | "startAt" | "allDay" | "timezone">, events: google.CalendarEvent[]): google.CalendarEvent | null {
  const flights = it.kind === "travel" ? flightNumbers(it.title) : [];
  for (const e of events) {
    const title = e.summary ?? "";
    // Same flight number only counts on the same date (give or take a day): he flies the same routes often.
    if (flights.length && flightNumbers(title).some((f) => flights.includes(f))) {
      const when = e.start.dateTime ? new Date(e.start.dateTime).getTime() : e.start.date ? Date.parse(e.start.date + "T12:00:00Z") : NaN;
      if (Math.abs(when - it.startAt.getTime()) <= 36 * 3600_000) return e;
      continue;
    }
    if (it.allDay) {
      if (e.start.date === ymdInZone(it.startAt, it.timezone) && similarity(it.title, title) >= 0.6) return e;
    } else if (e.start.dateTime) {
      const diff = Math.abs(new Date(e.start.dateTime).getTime() - it.startAt.getTime());
      if (diff <= 15 * 60_000 && similarity(it.title, title) >= 0.5) return e;
    }
  }
  return null;
}

// An item already in the EBM OS calendar, in the shape findDuplicate compares against.
function asEvent(it: Item): google.CalendarEvent {
  const start = it.allDay ? { date: ymdInZone(it.startAt, it.timezone) } : { dateTime: it.startAt.toISOString() };
  return { id: it.calendarEventId ?? it.id, summary: it.title, start, htmlLink: `ebm-os:${it.id}` } as google.CalendarEvent;
}

export async function syncCalendar(): Promise<{ added: number; duplicates: number; removed: number; failed: number; skipped?: string }> {
  if (!writesEnabled()) return { added: 0, duplicates: 0, removed: 0, failed: 0, skipped: "calendar writes are off here" };
  const run = await withLease("calendar", 3 * 60_000, syncLocked);
  return run.result ?? { added: 0, duplicates: 0, removed: 0, failed: 0, skipped: "another sync is running" };
}

async function syncLocked() {
  const db = await getDb();
  const out = { added: 0, duplicates: 0, removed: 0, failed: 0 };
  for (const conn of scannedMailboxes(await listConnections("google"))) {
    const calId = await ensureEbmCalendar(conn.id);

    // 1. Remove events replaced by a newer version of their document.
    for (const it of await db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.connectionId, conn.id), eq(schema.scheduleItems.status, "to_remove")))) {
      try {
        if (it.calendarEventId) await google.deleteEvent(conn.id, it.calendarId ?? calId, it.calendarEventId);
        await db.update(schema.scheduleItems).set({ status: "superseded", decidedAt: new Date() }).where(eq(schema.scheduleItems.id, it.id));
        out.removed++;
      } catch (e) {
        await db.update(schema.scheduleItems).set({ lastError: (e as Error).message.slice(0, 300) }).where(eq(schema.scheduleItems.id, it.id));
      }
    }

    // 2. Add new items.
    const items = await db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.connectionId, conn.id), eq(schema.scheduleItems.status, "new")));
    if (!items.length) continue;
    const emailIds = [...new Set(items.map((i) => i.emailId))];
    const mails = new Map((await db.select().from(schema.emails).where(inArray(schema.emails.id, emailIds))).map((m) => [m.id, m]));
    const minT = new Date(Math.min(...items.map((i) => i.startAt.getTime())) - 2 * 86_400_000);
    const maxT = new Date(Math.max(...items.map((i) => (i.endAt ?? i.startAt).getTime())) + 2 * 86_400_000);
    const own = await google.listEvents(conn.id, "primary", minT, maxT);
    // What EBM OS already put in, as calendar-like entries, so two emails describing the same thing
    // ("FP1 - Monza" and "Free Practice 1 - Monza") don't become two events.
    const ours: google.CalendarEvent[] = (
      await db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.connectionId, conn.id), eq(schema.scheduleItems.status, "added")))
    ).map(asEvent);

    for (const it of items) {
      try {
        const dup = findDuplicate(it, own) ?? findDuplicate(it, ours.filter((o) => o.id !== it.calendarEventId));
        if (dup) {
          await db.update(schema.scheduleItems).set({ status: "duplicate", duplicateOf: dup.htmlLink, decidedAt: new Date() }).where(eq(schema.scheduleItems.id, it.id));
          out.duplicates++;
          continue;
        }
        const existing = await google.findEventByKey(conn.id, calId, it.fingerprint);
        const ev = existing ?? (await google.createEvent(conn.id, calId, eventPayload(it, mails.get(it.emailId) ?? null)));
        await db.update(schema.scheduleItems).set({ status: "added", calendarEventId: ev.id, calendarId: calId, decidedAt: new Date(), lastError: null }).where(eq(schema.scheduleItems.id, it.id));
        ours.push(asEvent({ ...it, calendarEventId: ev.id }));
        out.added++;
      } catch (e) {
        const attempts = it.attempts + 1;
        const msg = (e as Error).message;
        await db.update(schema.scheduleItems).set({ attempts, lastError: msg.slice(0, 300), status: attempts >= MAX_ATTEMPTS ? "failed" : "new" }).where(eq(schema.scheduleItems.id, it.id));
        out.failed++;
        if (attempts >= MAX_ATTEMPTS) await opsAlert(`cal-failed:${it.id}`, `Could not add to calendar: ${it.title}`, `${msg}\n${it.sourceLink}`);
      }
    }
  }
  if (out.added || out.removed) await log("system", "calendar.sync", out);
  return out;
}

// Remove everything one email added (used from the dashboard).
export async function removeEmailItems(emailId: string) {
  const db = await getDb();
  const items = await db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.emailId, emailId), inArray(schema.scheduleItems.status, ["added", "new"])));
  for (const it of items) {
    if (it.calendarEventId && it.calendarId && writesEnabled()) await google.deleteEvent(it.connectionId, it.calendarId, it.calendarEventId);
    await db.update(schema.scheduleItems).set({ status: "removed", decidedAt: new Date() }).where(eq(schema.scheduleItems.id, it.id));
  }
  await log("earl", "email.remove_all", { emailId, count: items.length });
  return items.length;
}

export async function removeItem(itemId: string) {
  const db = await getDb();
  const [it] = await db.select().from(schema.scheduleItems).where(eq(schema.scheduleItems.id, itemId));
  if (!it) return;
  if (it.calendarEventId && it.calendarId && writesEnabled()) await google.deleteEvent(it.connectionId, it.calendarId, it.calendarEventId);
  await db.update(schema.scheduleItems).set({ status: "removed", decidedAt: new Date() }).where(eq(schema.scheduleItems.id, itemId));
  await log("earl", "item.remove", { itemId, title: it.title });
}
