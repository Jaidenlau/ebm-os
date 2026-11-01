import { and, desc, gte, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";

// Read-only queries for the dashboard.

export async function addedByEmail(days = 14) {
  const db = await getDb();
  const since = new Date(Date.now() - days * 86_400_000);
  const items = await db
    .select()
    .from(schema.scheduleItems)
    .where(and(inArray(schema.scheduleItems.status, ["added", "duplicate", "new", "failed"]), gte(schema.scheduleItems.createdAt, since)))
    .orderBy(schema.scheduleItems.startAt);
  const ids = [...new Set(items.map((i) => i.emailId))];
  const mails = ids.length ? await db.select().from(schema.emails).where(inArray(schema.emails.id, ids)) : [];
  const byId = new Map(mails.map((m) => [m.id, m]));
  return ids
    .map((id) => ({
      emailId: id,
      subject: byId.get(id)?.subject ?? "(email)",
      from: (byId.get(id)?.from ?? "").replace(/<.*>/, "").replace(/"/g, "").trim(),
      receivedAt: byId.get(id)?.receivedAt ?? new Date(0),
      items: items.filter((i) => i.emailId === id),
    }))
    .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
}

export async function recentActivity(limit = 25) {
  const db = await getDb();
  return db.select().from(schema.activity).orderBy(desc(schema.activity.at)).limit(limit);
}
