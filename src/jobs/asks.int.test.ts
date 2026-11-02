// "Waiting on" against the local Postgres, with the AI replaced by a script (no credit, no real mail).
//   INTEGRATION=1 DATABASE_URL=postgres://postgres:ebm@localhost:5433/ebm npx vitest run src/jobs/asks.int.test.ts
import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from "vitest";
import { eq, inArray } from "drizzle-orm";

const ai = vi.hoisted(() => ({ script: new Map<string, unknown>(), calls: [] as string[], fail: null as Error | null }));

vi.mock("@/lib/extract", async () => {
  const real = await vi.importActual<typeof import("@/lib/extract")>("@/lib/extract");
  return {
    ...real,
    callTool: vi.fn(async (_system: string, user: string) => {
      const subject = user.match(/^SUBJECT: (.*)$/m)?.[1] ?? "";
      ai.calls.push(subject);
      if (ai.fail) throw ai.fail;
      const s = ai.script.get(subject);
      const open = user.match(/- id ([0-9a-f-]{36}):/)?.[1] ?? null;
      return typeof s === "function" ? (s as (open: string | null) => unknown)(open) : (s ?? { asks: [] });
    }),
  };
});

import { getDb, schema } from "@/db";
import { processSent, markReplies, setAskStatus, waitingSummary } from "./asks";
import { DEFAULT_STAFF } from "@/lib/asks";
import { AiServiceError } from "@/lib/ai-errors";
import type { Connection } from "@/connectors/vault";

const CONN = { id: "google:asks-test@example.invalid", provider: "google", label: "asks-test@example.invalid" } as unknown as Connection;
const ANDREW = "andrew@earlbambermotorsport.com";
const BEN = "ben@earlbambermotorsport.com";
const T = (h: number) => new Date(Date.UTC(2026, 9, 26, 0, 0) + h * 3600_000);
const ids: string[] = [];

function sent(id: string, subject: string, h: number, opts: { to?: string; thread?: string; text?: string } = {}) {
  ids.push(id);
  return { id, threadId: opts.thread ?? `th-${id}`, subject, to: opts.to ?? `Andrew Blakey <${ANDREW}>`, cc: "", sentAt: T(h), text: opts.text ?? "Hi Andrew,\n\nCould you please check with DSV on the shipping timeline?\n\nThanks\nEarl" };
}
async function inbound(id: string, thread: string, from: string, h: number, snippet = "On it, will confirm by tonight") {
  const db = await getDb();
  await db.insert(schema.emails).values({ id, connectionId: CONN.id, threadId: thread, from, subject: "Re", receivedAt: T(h), snippet, status: "done" });
}
async function asks() {
  const db = await getDb();
  return db.select().from(schema.asks).where(inArray(schema.asks.threadId, ids.map((i) => `th-${i}`).concat(["th-shared"])));
}
const check = { people: [ANDREW], what: "Check the shipping timeline with DSV", quote: "check with DSV on the shipping timeline", due: null, dueQuote: null, sameAs: null };

async function wipe() {
  const db = await getDb();
  await db.delete(schema.asks).where(inArray(schema.asks.threadId, ids.map((i) => `th-${i}`).concat(["th-shared"])));
  if (ids.length) await db.delete(schema.sentMail).where(inArray(schema.sentMail.id, ids));
  await db.delete(schema.emails).where(eq(schema.emails.connectionId, CONN.id));
  ai.script.clear();
  ai.calls.length = 0;
  ai.fail = null;
}

describe.skipIf(!process.env.INTEGRATION)("waiting on", () => {
  beforeAll(() => { process.env.EBM_TIMEZONE = "Asia/Singapore"; });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); ids.length = 0; });

  it("an email to people outside the team is skipped without asking the AI", async () => {
    const r = await processSent(CONN, sent("s-ext", "Hampton Downs", 0, { to: "Jamie <jtaylor@porsche.co.nz>" }), DEFAULT_STAFF);
    expect(r).toEqual({ toStaff: false, asks: 0 });
    expect(ai.calls).toEqual([]);
    const db = await getDb();
    expect((await db.select().from(schema.sentMail).where(eq(schema.sentMail.id, "s-ext")))[0].status).toBe("skipped");
  });

  it("a request is saved once, even if the email is read twice", async () => {
    ai.script.set("DSV", { asks: [check] });
    const e = sent("s1", "DSV", 0);
    await processSent(CONN, e, DEFAULT_STAFF);
    await processSent(CONN, e, DEFAULT_STAFF);
    const rows = await asks();
    expect(rows.map((r) => [r.person, r.what, r.status])).toEqual([[ANDREW, "Check the shipping timeline with DSV", "waiting"]]);
  });

  it("an answer from the person asked, in the same thread, marks it answered; someone else's doesn't", async () => {
    ai.script.set("DSV", { asks: [check] });
    await processSent(CONN, sent("s2", "DSV", 0), DEFAULT_STAFF);
    await inbound("in-ben", "th-s2", `Ben <${BEN}>`, 1);
    expect(await markReplies()).toBe(0);
    await inbound("in-andrew", "th-s2", `Andrew Blakey <${ANDREW}>`, 2);
    expect(await markReplies()).toBe(1);
    const [a] = await asks();
    expect(a.status).toBe("replied");
    expect(a.replyEmailId).toBe("in-andrew");
    expect(a.replySnippet).toBe("On it, will confirm by tonight");
  });

  it("an answer from before the request doesn't count", async () => {
    ai.script.set("DSV", { asks: [check] });
    await inbound("in-early", "th-s3", `Andrew <${ANDREW}>`, -5);
    await processSent(CONN, sent("s3", "DSV", 0), DEFAULT_STAFF);
    expect(await markReplies()).toBe(0);
  });

  it("asked again: back to waiting, counted once, and only a newer answer settles it", async () => {
    ai.script.set("DSV", { asks: [check] });
    ai.script.set("Re: DSV", (open: string | null) => ({ asks: [{ ...check, what: "Update on the DSV timeline", quote: "any update", sameAs: open }] }));
    await processSent(CONN, sent("s4", "DSV", 0, { thread: "th-shared" }), DEFAULT_STAFF);
    await inbound("in-a1", "th-shared", `Andrew <${ANDREW}>`, 1, "Will check");
    await markReplies();
    const chase = sent("s5", "Re: DSV", 24, { thread: "th-shared", text: "Andrew, any update?\n\nEarl" });
    await processSent(CONN, chase, DEFAULT_STAFF);
    await processSent(CONN, chase, DEFAULT_STAFF); // read twice
    let [a] = await asks();
    expect([a.status, a.chaseCount, a.lastChasedAt?.toISOString()]).toEqual(["waiting", 1, T(24).toISOString()]);
    expect(await markReplies()).toBe(0); // the 1h answer is older than the chase
    await inbound("in-a2", "th-shared", `Andrew <${ANDREW}>`, 26, "Container lands Friday");
    expect(await markReplies()).toBe(1);
    [a] = await asks();
    expect([a.status, a.replyEmailId]).toEqual(["replied", "in-a2"]);
  });

  it("a request to the group is answered by any of them", async () => {
    ai.script.set("Payment", { asks: [{ ...check, people: [BEN, ANDREW], what: "Confirm when the 100K AUD is sent", quote: "check with DSV" }] });
    await processSent(CONN, sent("s6", "Payment", 0, { to: `Ben <${BEN}>, Andrew <${ANDREW}>` }), DEFAULT_STAFF);
    await inbound("in-g", "th-s6", `Andrew <${ANDREW}>`, 3);
    expect(await markReplies()).toBe(1);
    const [a] = await asks();
    expect([a.person, a.people, a.status]).toEqual([BEN, [BEN, ANDREW], "replied"]);
  });

  it("when the AI is down nothing is lost: the email waits and its tries aren't used up", async () => {
    ai.fail = new AiServiceError("credit balance is too low");
    await expect(processSent(CONN, sent("s7", "DSV", 0), DEFAULT_STAFF)).rejects.toBeInstanceOf(AiServiceError);
    const db = await getDb();
    const [row] = await db.select().from(schema.sentMail).where(eq(schema.sentMail.id, "s7"));
    expect([row.status, row.attempts]).toEqual(["new", 0]);
    ai.fail = null;
    ai.script.set("DSV", { asks: [check] });
    await processSent(CONN, sent("s7", "DSV", 0), DEFAULT_STAFF);
    expect((await asks()).length).toBe(1);
  });

  it("Earl's buttons: done, undo, still waiting", async () => {
    ai.script.set("DSV", { asks: [check] });
    await processSent(CONN, sent("s8", "DSV", 0), DEFAULT_STAFF);
    await inbound("in-8", "th-s8", `Andrew <${ANDREW}>`, 2);
    await markReplies();
    let [a] = await asks();
    await setAskStatus(a.id, "done");
    await setAskStatus(a.id, "reopen");
    [a] = await asks();
    expect(a.status).toBe("replied"); // undo puts the answer back
    await setAskStatus(a.id, "still_waiting");
    [a] = await asks();
    expect(a.status).toBe("waiting");
    expect(await markReplies()).toBe(0); // the old answer doesn't close it again
  });

  it("the brief line counts what's waiting per person", async () => {
    ai.script.set("DSV", { asks: [{ ...check, due: "2026-10-27", dueQuote: "shipping timeline" }] });
    await processSent(CONN, sent("s9", "DSV", 0), DEFAULT_STAFF);
    const s = await waitingSummary(T(24 * 4));
    const andrew = s.people.find((p) => p.name === "Andrew")!;
    expect(andrew.count).toBeGreaterThanOrEqual(1);
    expect(andrew.overdue).toBeGreaterThanOrEqual(1);
  });
});
