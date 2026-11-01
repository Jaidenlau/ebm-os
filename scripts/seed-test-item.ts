// Puts ONE fake pending item on Jaiden's own Google connection so Add/Undo can be tested safely.
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import { fingerprint, toInstant } from "@/lib/extract";
async function main() {
  const db = await getDb();
  const connectionId = "google:jaiden@autoploy.us";
  await db.insert(schema.emails).values({ id: "test-email", connectionId, threadId: "t", from: "EBM OS test <test@autoploy.us>", subject: "TEST: Add/Undo check (safe to skip)", receivedAt: new Date(), attachments: [] }).onConflictDoNothing();
  const start = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10) + "T10:00";
  await db.insert(schema.scheduleItems).values({
    id: randomUUID(), emailId: "test-email", connectionId, title: "EBM OS test event (delete me)", kind: "other",
    startAt: toInstant(start, "Asia/Hong_Kong"), endAt: toInstant(start.replace("10:00", "10:30"), "Asia/Hong_Kong"), allDay: false, timezone: "Asia/Hong_Kong",
    location: null, notes: null, sourceName: "email body", sourceQuote: "test", sourceLink: "https://mail.google.com", confidence: 99,
    fingerprint: fingerprint({ title: "EBM OS test event " + Date.now(), kind: "other", start }),
  });
  console.log("seeded test item");
  process.exit(0);
}
main();
