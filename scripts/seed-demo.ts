// Puts a few fake pending items in the local database so the UI can be checked without real mail.
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import { saveConnection, markOk } from "@/connectors/vault";
import { fingerprint, toInstant } from "@/lib/extract";

async function main() {
  const db = await getDb();
  await saveConnection({ id: "google:demo@example.com", provider: "google", label: "demo@example.com", secret: { refresh_token: "demo" } });
  await markOk("google:demo@example.com");
  const rows = [
    { title: "FP1 - Barcelona", kind: "session", start: "2026-11-14T09:00", end: "2026-11-14T10:30", tz: "Europe/Madrid", q: "FP1 09:00 - 10:30", src: "BCN_Timetable.pdf", conf: 96 },
    { title: "Flight SIN-BCN SQ378", kind: "travel", start: "2026-11-12T23:55", end: "2026-11-13T07:10", tz: "Asia/Singapore", q: "SQ378 SIN 23:55 - BCN 07:10", src: "Driver Travel BCN.pdf", conf: 92 },
    { title: "Entry deadline - Sepang 12H", kind: "deadline", start: "2026-12-03", end: null, tz: "Asia/Kuala_Lumpur", q: "Entries close 3 December", src: "email body", conf: 70 },
  ];
  for (const r of rows) {
    await db.insert(schema.scheduleItems).values({
      id: randomUUID(), emailId: "demo", connectionId: "google:demo@example.com", title: r.title, kind: r.kind,
      startAt: toInstant(r.start, r.tz), endAt: r.end ? toInstant(r.end, r.tz) : null, allDay: !r.start.includes("T"), timezone: r.tz,
      location: null, notes: null, sourceName: r.src, sourceQuote: r.q, sourceLink: "https://mail.google.com/mail/u/0/#all/demo",
      confidence: r.conf, fingerprint: fingerprint({ title: r.title, kind: r.kind as "session", start: r.start }),
    }).onConflictDoNothing();
  }
  console.log("seeded", rows.length);
  process.exit(0);
}
main();
