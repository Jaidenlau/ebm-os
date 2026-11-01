// Database tests for the document-version rules. Run against the local Postgres:
//   INTEGRATION=1 DATABASE_URL=postgres://postgres:ebm@localhost:5433/ebm npx vitest run src/jobs/pipeline.int.test.ts
// Uses a fake mailbox id and removes everything it created.
import { describe, it, expect, afterAll, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { saveItems } from "./ingest";
import type { Connection } from "@/connectors/vault";
import type { FoundItem } from "@/lib/extract";
import { familyKey } from "@/lib/verify";

const CONN = { id: "google:version-test@example.invalid", provider: "google", label: "version-test@example.invalid" } as unknown as Connection;

function item(title: string, start: string, sourceName: string): FoundItem {
  return { title, kind: "session", start, end: null, allDay: false, timezone: "Europe/Rome", endTimezone: null, location: null, sourceName, sourceQuote: `${title} ${start.slice(11)}`, dateQuote: null, confidence: 95, family: familyKey(sourceName) };
}

async function email(id: string, receivedAt: string) {
  const db = await getDb();
  await db.insert(schema.emails).values({ id, connectionId: CONN.id, threadId: id, from: "test", subject: id, receivedAt: new Date(receivedAt), status: "done" });
}

async function statuses() {
  const db = await getDb();
  const rows = await db.select().from(schema.scheduleItems).where(eq(schema.scheduleItems.connectionId, CONN.id));
  return Object.fromEntries(rows.map((r) => [`${r.title}@${r.emailId}`, r.status]));
}

async function wipe() {
  const db = await getDb();
  await db.delete(schema.scheduleItems).where(eq(schema.scheduleItems.connectionId, CONN.id));
  await db.delete(schema.emails).where(eq(schema.emails.connectionId, CONN.id));
}

describe.skipIf(!process.env.INTEGRATION)("document versions", () => {
  beforeEach(wipe);
  afterAll(wipe);

  it("newer version read second replaces the changed dates", async () => {
    await email("v1", "2026-10-20T10:00:00Z");
    await email("v2", "2026-10-25T10:00:00Z");
    await saveItems(CONN, "v1", new Date("2026-10-20T10:00:00Z"), [item("FP1 - Test", "2026-12-04T09:00", "Timetable V1.pdf"), item("FP2 - Test", "2026-12-04T14:00", "Timetable V1.pdf")]);
    await saveItems(CONN, "v2", new Date("2026-10-25T10:00:00Z"), [item("FP1 - Test", "2026-12-04T09:00", "Timetable V2.pdf"), item("FP2 - Test", "2026-12-04T15:00", "Timetable V2.pdf")]);
    expect(await statuses()).toEqual({ "FP1 - Test@v1": "new", "FP2 - Test@v1": "superseded", "FP2 - Test@v2": "new" });
  });

  it("older version read second (retry or backlog) does not bring old dates back", async () => {
    await email("v1", "2026-10-20T10:00:00Z");
    await email("v2", "2026-10-25T10:00:00Z");
    await saveItems(CONN, "v2", new Date("2026-10-25T10:00:00Z"), [item("FP1 - Test", "2026-12-04T09:00", "Timetable V2.pdf"), item("FP2 - Test", "2026-12-04T15:00", "Timetable V2.pdf")]);
    await saveItems(CONN, "v1", new Date("2026-10-20T10:00:00Z"), [item("FP1 - Test", "2026-12-04T09:00", "Timetable V1.pdf"), item("FP2 - Test", "2026-12-04T14:00", "Timetable V1.pdf")]);
    expect(await statuses()).toEqual({ "FP1 - Test@v2": "new", "FP2 - Test@v2": "new", "FP2 - Test@v1": "superseded" });
  });

  it("version numbers beat arrival order", async () => {
    await email("a", "2026-10-25T10:00:00Z"); // V1 forwarded late
    await email("b", "2026-10-20T10:00:00Z"); // V3 sent earlier
    await saveItems(CONN, "b", new Date("2026-10-20T10:00:00Z"), [item("Race - Test", "2026-12-06T13:00", "Schedule rev 3.pdf")]);
    await saveItems(CONN, "a", new Date("2026-10-25T10:00:00Z"), [item("Race - Test", "2026-12-06T12:00", "Schedule rev 1.pdf")]);
    expect(await statuses()).toEqual({ "Race - Test@b": "new", "Race - Test@a": "superseded" });
  });

  it("the same version sent twice changes nothing", async () => {
    await email("x", "2026-10-20T10:00:00Z");
    await email("y", "2026-10-20T10:00:00Z");
    await saveItems(CONN, "x", new Date("2026-10-20T10:00:00Z"), [item("FP1 - Test", "2026-12-04T09:00", "Timetable V2.pdf")]);
    await saveItems(CONN, "y", new Date("2026-10-20T10:00:00Z"), [item("Warm up - Test", "2026-12-04T08:00", "Timetable V2.pdf")]);
    expect(await statuses()).toEqual({ "FP1 - Test@x": "new", "Warm up - Test@y": "new" });
  });
});

import { withLease, getSetting } from "@/lib/settings";
describe.skipIf(!process.env.INTEGRATION)("lease lock", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it("one runner at a time, kept alive while working, free as soon as it finishes", async () => {
    const seen: boolean[] = [];
    const long = withLease("test-lease", 1_500, async () => {
      await sleep(3_500); // longer than the ttl: renewal must keep it held
      return "done";
    });
    await sleep(2_000);
    seen.push((await withLease("test-lease", 1_500, async () => "x")).ran);
    await sleep(1_000);
    seen.push((await withLease("test-lease", 1_500, async () => "x")).ran);
    expect(await long).toEqual({ ran: true, result: "done" });
    seen.push((await withLease("test-lease", 1_500, async () => "x")).ran);
    expect(seen).toEqual([false, false, true]);
    expect(await getSetting("lock:test-lease")).toBeNull();
  }, 10_000);
});
