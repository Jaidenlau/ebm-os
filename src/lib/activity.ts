import { randomUUID } from "node:crypto";
import { desc } from "drizzle-orm";
import { getDb, schema } from "@/db";

export async function log(actor: "system" | "earl", action: string, detail: Record<string, unknown> = {}) {
  const db = await getDb();
  await db.insert(schema.activity).values({ id: randomUUID(), actor, action, detail });
}

export async function recentActivity(limit = 30) {
  const db = await getDb();
  return db.select().from(schema.activity).orderBy(desc(schema.activity.at)).limit(limit);
}
