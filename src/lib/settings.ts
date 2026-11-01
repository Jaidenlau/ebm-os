import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

export async function getSetting<T>(key: string): Promise<T | null> {
  const db = await getDb();
  const [row] = await db.select().from(schema.settings).where(eq(schema.settings.key, key));
  return (row?.value as T) ?? null;
}

// Setting a key to null (or undefined) removes it; getSetting then returns null.
export async function setSetting(key: string, value: unknown) {
  const db = await getDb();
  if (value === null || value === undefined) {
    await db.delete(schema.settings).where(eq(schema.settings.key, key));
    return;
  }
  await db
    .insert(schema.settings)
    .values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedAt: new Date() } });
}

// Lease lock: only one runner of a job at a time, across processes and deploy overlaps.
// The holder renews the lease while it works, so ttlMs can be short: if the holder dies (deploy, crash)
// the job is free again within ttlMs instead of being blocked for the length of a whole run.
export async function withLease<T>(name: string, ttlMs: number, fn: () => Promise<T>): Promise<{ ran: boolean; result?: T }> {
  const db = await getDb();
  const key = `lock:${name}`;
  const holder = randomUUID();
  const until = new Date(Date.now() + ttlMs).toISOString();
  const got = await db.execute(sql`
    insert into settings (key, value, updated_at)
    values (${key}, ${JSON.stringify({ holder, until })}::jsonb, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()
    where (settings.value->>'until')::timestamptz < now()
    returning key`);
  if (!got.rows.length) return { ran: false };
  const renew = setInterval(() => {
    const next = new Date(Date.now() + ttlMs).toISOString();
    db.execute(sql`update settings set value = jsonb_set(value, '{until}', to_jsonb(${next}::text)), updated_at = now() where key = ${key} and value->>'holder' = ${holder}`).catch((e) => console.error(`[lease] ${name}: renew failed`, (e as Error).message));
  }, Math.max(1_000, Math.floor(ttlMs / 3)));
  try {
    return { ran: true, result: await fn() };
  } finally {
    clearInterval(renew);
    await db.execute(sql`delete from settings where key = ${key} and value->>'holder' = ${holder}`);
  }
}
