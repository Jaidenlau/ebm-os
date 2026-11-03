// "Needs you" against the local Postgres, with Gmail and the AI replaced (no credit, no real mail).
//   INTEGRATION=1 DATABASE_URL=postgres://postgres:ebm@localhost:5433/ebm npx vitest run src/jobs/triage.int.test.ts
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";

const fake = vi.hoisted(() => ({ ai: new Map<string, unknown>(), calls: [] as string[], fail: new Set<string>() }));

vi.mock("@/lib/extract", async () => {
  const real = await vi.importActual<typeof import("@/lib/extract")>("@/lib/extract");
  return {
    ...real,
    callTool: vi.fn(async (_s: string, user: string) => {
      const subject = user.match(/^SUBJECT: (.*)$/m)?.[1] ?? "";
      fake.calls.push(subject);
      return fake.ai.get(subject) ?? { priority: "P3", needsYou: false, why: "Nothing for you", actions: [], dueDate: null, dueQuote: null };
    }),
  };
});
vi.mock("@/connectors/google", async () => {
  const real = await vi.importActual<typeof import("@/connectors/google")>("@/connectors/google");
  return {
    ...real,
    getMessage: vi.fn(async (_c: string, id: string) => {
      if (fake.fail.has(id)) throw new Error("Google 500 backend error");
      return { id, threadId: `th-${id}`, internalDate: "0", snippet: "", payload: { mimeType: "text/plain", headers: [{ name: "To", value: "earl@example.invalid" }], body: { data: Buffer.from("Please sign the entry by Friday 6 November.").toString("base64url") } } };
    }),
  };
});

import { getDb, schema } from "@/db";
import { triageNew, closeReplied, needsYouForPage, setTriageStatus } from "./triage";

const CONN = "google:triage-test@example.invalid";
const T = (h: number) => new Date(Date.now() - 48 * 3600_000 + h * 3600_000);
const ids: string[] = [];

async function inbox(id: string, from: string, subject: string, h: number, thread = `th-${id}`) {
  ids.push(id);
  const db = await getDb();
  await db.insert(schema.emails).values({ id, connectionId: CONN, threadId: thread, from, subject, receivedAt: T(h), status: "done" });
}
async function triaged() {
  const db = await getDb();
  return Object.fromEntries((await db.select().from(schema.emailTriage).where(eq(schema.emailTriage.connectionId, CONN))).map((r) => [r.emailId, r]));
}
async function wipe() {
  const db = await getDb();
  await db.delete(schema.emailTriage).where(eq(schema.emailTriage.connectionId, CONN));
  await db.delete(schema.emails).where(eq(schema.emails.connectionId, CONN));
  if (ids.length) await db.delete(schema.sentMail).where(inArray(schema.sentMail.threadId, ids.map((i) => `th-${i}`)));
  await db.delete(schema.settings).where(inArray(schema.settings.key, ids.map((i) => `triage:fail:${i}`)));
  fake.ai.clear();
  fake.calls.length = 0;
  fake.fail.clear();
}

describe.skipIf(!process.env.INTEGRATION)("needs you", () => {
  beforeEach(wipe);
  afterAll(wipe);

  it("people get the AI read; automated senders are settled by rule for free", async () => {
    fake.ai.set("2027 entry", { priority: "P1", needsYou: true, why: "Porsche wants the 2027 entry signed", actions: [{ label: "Reply", kind: "reply", who: null }, { label: "Ask Andrew", kind: "delegate", who: "Andrew" }], dueDate: null, dueQuote: null });
    await inbox("t1", "Jamie <jtaylor@porsche.co.nz>", "2027 entry", 1);
    await inbox("t2", "Uber <noreply@uber.com>", "50% off", 2);
    const r = await triageNew({ hours: 72 });
    expect(r).toMatchObject({ ai: 1, rule: 1 });
    expect(fake.calls).toEqual(["2027 entry"]);
    const t = await triaged();
    expect([t.t1.priority, t.t1.status, t.t1.actions.length]).toEqual(["P1", "open", 2]);
    expect([t.t2.priority, t.t2.status]).toEqual(["P3", "done"]);
    expect((await triageNew({ hours: 72 }))).toMatchObject({ todo: 0 }); // never twice
  });

  it("an email Gmail keeps failing on shows up as 'open it yourself' after 3 tries, never lost", async () => {
    await inbox("t3", "Fabia <fabia@lawfirm.example>", "Manthey", 1);
    fake.fail.add("t3");
    for (let i = 0; i < 3; i++) await triageNew({ hours: 72 });
    const t = await triaged();
    expect([t.t3.priority, t.t3.why]).toEqual(["P2", "EBM OS couldn't read this one. Worth opening yourself."]);
  });

  it("when Earl answers in the thread it leaves the list; a team reply is shown", async () => {
    fake.ai.set("Freight", { priority: "P2", needsYou: true, why: "DSV needs the freight booking confirmed", actions: [], dueDate: null, dueQuote: null });
    fake.ai.set("Contract", { priority: "P1", needsYou: true, why: "Sign the contract", actions: [], dueDate: null, dueQuote: null });
    await inbox("t4", "DSV <ops@dsv.example>", "Freight", 1);
    await inbox("t5", "Lawyer <l@law.example>", "Contract", 1);
    await triageNew({ hours: 72 });
    await inbox("t4-andrew", "Andrew <andrew@earlbambermotorsport.com>", "Re: Freight", 3, "th-t4");
    const db = await getDb();
    await db.insert(schema.sentMail).values({ id: "s-t5", connectionId: CONN, threadId: "th-t5", sentAt: T(4), status: "skipped" });
    expect(await closeReplied()).toBe(1);
    const page = await needsYouForPage();
    const t4 = page.rows.find((r) => r.emailId === "t4")!;
    const t5 = page.rows.find((r) => r.emailId === "t5")!;
    expect([t4.status, t4.teamReplied]).toEqual(["open", ["Andrew"]]);
    expect(t5.status).toBe("replied");
    await db.delete(schema.sentMail).where(eq(schema.sentMail.id, "s-t5"));
  });

  it("Earl's buttons", async () => {
    fake.ai.set("Ask", { priority: "P2", needsYou: true, why: "x", actions: [], dueDate: null, dueQuote: null });
    await inbox("t6", "A <a@b.example>", "Ask", 1);
    await triageNew({ hours: 72 });
    await setTriageStatus("t6", "dismissed");
    expect((await triaged()).t6.status).toBe("dismissed");
    await setTriageStatus("t6", "open");
    expect((await triaged()).t6.status).toBe("open");
  });
});
