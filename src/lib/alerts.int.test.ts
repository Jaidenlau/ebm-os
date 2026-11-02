// Emails switched off: nothing is sent, and nothing floods out when they're switched back on.
//   INTEGRATION=1 DATABASE_URL=postgres://postgres:ebm@localhost:5433/ebm npx vitest run src/lib/alerts.int.test.ts
import { describe, it, expect, vi, afterAll, beforeEach } from "vitest";
import { like } from "drizzle-orm";

const sent = vi.hoisted(() => [] as string[]);
vi.mock("@/connectors/google", async () => {
  const real = await vi.importActual<typeof import("@/connectors/google")>("@/connectors/google");
  return { ...real, sendEmail: vi.fn(async (_from: string, m: { subject: string }) => { sent.push(m.subject); }) };
});

import { getDb, schema } from "@/db";
import { alertOnce } from "./alerts";
import { setSetting } from "./settings";

async function wipe() {
  const db = await getDb();
  await db.delete(schema.alerts).where(like(schema.alerts.key, "pause-test:%"));
  await setSetting("alerts:paused", null);
  sent.length = 0;
}

describe.skipIf(!process.env.INTEGRATION)("pausing emails", () => {
  beforeEach(() => { process.env.BRIEF_FROM = "google:sender@example.invalid"; return wipe(); });
  afterAll(wipe);

  it("paused: nothing goes out, and the alert counts as handled", async () => {
    await setSetting("alerts:paused", true);
    expect(await alertOnce("pause-test:1", "someone@example.invalid", "Bill", "x")).toBe("paused");
    expect(sent).toEqual([]);
    await setSetting("alerts:paused", null);
    expect(await alertOnce("pause-test:1", "someone@example.invalid", "Bill", "x")).toBe("already_sent");
    expect(sent).toEqual([]); // switching back on doesn't send the backlog
    expect(await alertOnce("pause-test:2", "someone@example.invalid", "New bill", "x")).toBe("sent");
    expect(sent).toEqual(["New bill"]);
  });
});
