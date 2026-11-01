// One-off: move the connections table from the local PGlite file into Postgres.
import "dotenv/config";
import * as schema from "@/db/schema";
async function main() {
  const { drizzle: dl } = await import("drizzle-orm/pglite");
  const { PGlite } = await import("@electric-sql/pglite");
  const src = dl(new PGlite("./data"), { schema });
  const rows = await src.select().from(schema.connections);
  const { drizzle: dp } = await import("drizzle-orm/node-postgres");
  const { Pool } = await import("pg");
  const dst = dp(new Pool({ connectionString: process.argv[2] }), { schema });
  for (const r of rows) await dst.insert(schema.connections).values(r).onConflictDoUpdate({ target: schema.connections.id, set: r });
  console.log(`copied ${rows.length} connections: ${rows.map((r) => r.label).join(", ")}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
