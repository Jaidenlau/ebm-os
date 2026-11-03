// Car parts become team tasks, and close themselves when the sheet shows a new date.
//   INTEGRATION=1 DATABASE_URL=postgres://postgres:ebm@localhost:5433/ebm npx vitest run src/jobs/fleet.int.test.ts
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { syncExpiryTasks, setRenewalOwner, type FleetSnapshot } from "./fleet";
import { setSetting } from "@/lib/settings";
import type { Car } from "@/lib/fleet";

const NOW = new Date("2026-11-03T04:00:00Z");
const car = (tab: string, parts: [string, string | null][]): Car => ({ tab, brand: "", model: "", category: "", fin: "", startNo: "", lastEdit: null, empty: false, parts: parts.map(([part, expiry]) => ({ part, manufacturer: "", model: "", expiryRaw: expiry ?? "", expiry, precision: "day", serial: "", fiaStandard: "", required: true })) });
const snap = (cars: Car[]): FleetSnapshot => ({ at: "", sheetId: "x", sheetName: "Test sheet", modifiedTime: "", modifiedBy: null, cars });
const TAB = "TEST-CAR";

async function tasks() {
  const db = await getDb();
  return db.select().from(schema.asks).where(and(eq(schema.asks.source, "expiry"), like(schema.asks.fingerprint, `expiry:${TAB}%`)));
}
async function wipe() {
  const db = await getDb();
  await db.delete(schema.asks).where(like(schema.asks.fingerprint, `expiry:${TAB}%`));
  await setSetting("expiry:owner", null);
}

describe.skipIf(!process.env.INTEGRATION)("expiry tasks", () => {
  beforeEach(wipe);
  afterAll(wipe);

  it("expired and soon-expiring parts become tasks for the owner, once", async () => {
    const s = snap([car(TAB, [["FL- Hom. Nr. EX.", "2025-01-03"], ["Seatbelt", "2026-12-01"], ["Seat", "2031-12-31"]])]);
    await syncExpiryTasks(s, NOW);
    await syncExpiryTasks(s, NOW);
    const t = await tasks();
    expect(t.map((x) => [x.what, x.person, x.dueDate, x.status]).sort()).toEqual([
      [`${TAB}: renew fire extinguisher`, "andrew@earlbambermotorsport.com", "2026-11-03", "waiting"],
      [`${TAB}: renew seatbelt`, "andrew@earlbambermotorsport.com", "2026-12-01", "waiting"],
    ]);
  });

  it("closes by itself when the sheet shows a new, later date", async () => {
    await syncExpiryTasks(snap([car(TAB, [["FL- Hom. Nr. EX.", "2025-01-03"]])]), NOW);
    await syncExpiryTasks(snap([car(TAB, [["FL- Hom. Nr. EX.", "2028-01-31"]])]), NOW);
    const [t] = await tasks();
    expect([t.status, t.replyFrom]).toEqual(["done", "sheet"]);
    expect(t.replySnippet).toContain("2028-01-31");
  });

  it("a new owner takes over every open part", async () => {
    await syncExpiryTasks(snap([car(TAB, [["Seatbelt", "2026-12-01"]])]), NOW);
    await setRenewalOwner("ben@earlbambermotorsport.com");
    const [t] = await tasks();
    expect(t.person).toBe("ben@earlbambermotorsport.com");
  });
});
