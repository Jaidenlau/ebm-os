// npx tsx scripts/purge-mailbox.ts <connectionId>  -> removes every email and item pulled from that mailbox
import "dotenv/config";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
async function main() {
  const id = process.argv[2];
  const db = await getDb();
  const a = await db.delete(schema.scheduleItems).where(eq(schema.scheduleItems.connectionId, id)).returning({ id: schema.scheduleItems.id });
  const b = await db.delete(schema.emails).where(eq(schema.emails.connectionId, id)).returning({ id: schema.emails.id });
  console.log(`removed ${a.length} items and ${b.length} emails from ${id}`);
  process.exit(0);
}
main();
