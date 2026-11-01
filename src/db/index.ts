import * as schema from "./schema";
import { env } from "@/lib/env";
import type { PgDatabase } from "drizzle-orm/pg-core";

// One database handle for the whole app.
// Railway: DATABASE_URL (Postgres). Local dev/test: a PGlite file, no server needed.
type DB = PgDatabase<any, typeof schema>; // eslint-disable-line @typescript-eslint/no-explicit-any

declare global {
  // eslint-disable-next-line no-var
  var __ebmDb: Promise<DB> | undefined;
}

async function open(): Promise<DB> {
  if (env.databaseUrl) {
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: env.databaseUrl, max: 5 });
    const db = drizzle(pool, { schema }) as unknown as DB;
    await ensureSchema(db);
    return db;
  }
  const { drizzle } = await import("drizzle-orm/pglite");
  const { PGlite } = await import("@electric-sql/pglite");
  const client = new PGlite(env.localDataDir);
  const db = drizzle(client, { schema }) as unknown as DB;
  await ensureSchema(db);
  return db;
}

// Applies the SQL files in ./drizzle that have not been applied yet. Runs on every start, safe to repeat.
async function ensureSchema(db: DB) {
  const { readFileSync, existsSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { sql } = await import("drizzle-orm");
  const dir = join(process.cwd(), "drizzle");
  if (!existsSync(dir)) return;
  await db.execute(sql`create table if not exists _migrations (name text primary key)`);
  const done = new Set(((await db.execute(sql`select name from _migrations`)).rows as { name: string }[]).map((r) => r.name));
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    const text = readFileSync(join(dir, f), "utf8");
    for (const stmt of text.split("--> statement-breakpoint")) {
      if (!stmt.trim()) continue;
      try {
        await db.execute(sql.raw(stmt));
      } catch (e) {
        // Already applied (by drizzle-kit, or by an earlier start that stopped half way): carry on.
        const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
        const code = err.cause?.code ?? err.code;
        const text = `${err.message ?? ""} ${err.cause?.message ?? ""}`;
        const alreadyThere = ["42P07", "42701", "42710", "42P06", "42723"].includes(code ?? "") || /already exists/i.test(text);
        if (!alreadyThere) throw e;
      }
    }
    await db.execute(sql`insert into _migrations (name) values (${f}) on conflict do nothing`); // two starts at once: both fine
  }
}

export function getDb(): Promise<DB> {
  if (!globalThis.__ebmDb) globalThis.__ebmDb = open();
  return globalThis.__ebmDb;
}

export { schema };
