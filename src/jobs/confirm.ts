import { eq, and } from "drizzle-orm";
import { getDb, schema } from "@/db";
import * as google from "@/connectors/google";
import { log } from "@/lib/activity";

// One-tap confirm: writes the item to Google Calendar. Safe to retry: the event
// carries our item id, so a second confirm finds the existing event instead of duplicating.
export async function confirmItem(itemId: string, calendarId = "primary") {
  const db = await getDb();
  const [it] = await db.select().from(schema.scheduleItems).where(eq(schema.scheduleItems.id, itemId));
  if (!it) throw new Error("Item not found");
  if (it.status === "confirmed" && it.calendarEventId) return { eventId: it.calendarEventId, already: true };

  const existing = await google.findEventByKey(it.connectionId, calendarId, it.id);
  let eventId = existing?.id;
  let link = existing?.htmlLink;
  if (!eventId) {
    const start = it.allDay ? { date: it.startAt.toISOString().slice(0, 10) } : { dateTime: it.startAt.toISOString(), timeZone: it.timezone };
    const endDate = it.endAt ?? new Date(it.startAt.getTime() + (it.allDay ? 86_400_000 : 3_600_000));
    const end = it.allDay ? { date: endDate.toISOString().slice(0, 10) } : { dateTime: endDate.toISOString(), timeZone: it.timezone };
    const ev = await google.createEvent(it.connectionId, calendarId, {
      summary: it.title,
      location: it.location ?? undefined,
      description: `${it.notes ? it.notes + "\n\n" : ""}Source: ${it.sourceName}\n"${it.sourceQuote}"\n${it.sourceLink}\n\nAdded by EBM OS`,
      start,
      end,
      extendedProperties: { private: { ebmKey: it.id } },
    });
    eventId = ev.id;
    link = ev.htmlLink;
  }
  await db
    .update(schema.scheduleItems)
    .set({ status: "confirmed", calendarEventId: eventId, calendarId, decidedAt: new Date() })
    .where(eq(schema.scheduleItems.id, itemId));
  await log("earl", "item.confirm", { itemId, title: it.title, eventId });
  return { eventId, link, already: false };
}

export async function rejectItem(itemId: string) {
  const db = await getDb();
  const [it] = await db.select().from(schema.scheduleItems).where(eq(schema.scheduleItems.id, itemId));
  if (!it) throw new Error("Item not found");
  await db.update(schema.scheduleItems).set({ status: "rejected", decidedAt: new Date() }).where(eq(schema.scheduleItems.id, itemId));
  await log("earl", "item.reject", { itemId, title: it.title });
}

// Undo a confirm: removes the calendar event and puts the item back to pending.
export async function undoItem(itemId: string) {
  const db = await getDb();
  const [it] = await db.select().from(schema.scheduleItems).where(eq(schema.scheduleItems.id, itemId));
  if (!it) throw new Error("Item not found");
  if (it.calendarEventId && it.calendarId) await google.deleteEvent(it.connectionId, it.calendarId, it.calendarEventId);
  await db
    .update(schema.scheduleItems)
    .set({ status: "pending", calendarEventId: null, calendarId: null, decidedAt: null })
    .where(eq(schema.scheduleItems.id, itemId));
  await log("earl", "item.undo", { itemId, title: it.title });
}

// Confirm every pending item from one email. Returns how many were added.
export async function confirmEmail(emailId: string, calendarId = "primary") {
  const db = await getDb();
  const items = await db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.emailId, emailId), eq(schema.scheduleItems.status, "pending")));
  let n = 0;
  for (const it of items) {
    await confirmItem(it.id, calendarId);
    n++;
  }
  await log("earl", "email.confirm_all", { emailId, count: n });
  return n;
}

export async function rejectEmail(emailId: string) {
  const db = await getDb();
  await db
    .update(schema.scheduleItems)
    .set({ status: "rejected", decidedAt: new Date() })
    .where(and(eq(schema.scheduleItems.emailId, emailId), eq(schema.scheduleItems.status, "pending")));
  await log("earl", "email.skip_all", { emailId });
}
