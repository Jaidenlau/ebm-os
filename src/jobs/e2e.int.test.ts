// End-to-end tests of the real pipeline against the local Postgres, with the AI and Gmail replaced by
// stand-ins (so they run without credit and without touching any real mailbox or sending real email).
//   INTEGRATION=1 DATABASE_URL=postgres://postgres:ebm@localhost:5433/ebm npx vitest run src/jobs/e2e.int.test.ts
import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from "vitest";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";

const MAILBOX = "e2e-test@example.invalid";
const CONN_ID = `google:${MAILBOX}`;

beforeAll(() => {
  process.env.SCAN_MAILBOXES = MAILBOX;
  process.env.ALERT_TO = "alerts@example.invalid";
  process.env.OPS_ALERT_TO = "ops@example.invalid";
  process.env.BRIEF_FROM = "google:sender@example.invalid";
  process.env.INVOICE_ALERT_USD = "10000";
  process.env.EBM_TIMEZONE = "Asia/Singapore";
  process.env.BACKFILL_DAYS = "30";
});

// ---- stand-ins ------------------------------------------------------------------------------
type Raw = { items: unknown[]; invoices: unknown[] } | Error;
const ai = vi.hoisted(() => ({ script: new Map<string, Raw[]>(), calls: [] as string[] }));
const mail = vi.hoisted(() => ({ sent: [] as { from: string; to: string; subject: string; text: string }[], messages: new Map<string, unknown>(), list: [] as string[], fail: new Map<string, string>(), sendFailures: 0 }));

vi.mock("@/lib/extract", async () => {
  const real = await vi.importActual<typeof import("@/lib/extract")>("@/lib/extract");
  const respond = (input: { subject: string; sources: import("@/lib/extract").Source[]; sentAt: Date }, key: string) => {
    ai.calls.push(`${key}:${input.subject}`);
    const queue = ai.script.get(`${key}:${input.subject}`) ?? ai.script.get(input.subject) ?? [];
    const next = queue.length > 1 ? queue.shift()! : queue[0] ?? { items: [], invoices: [] };
    if (next instanceof Error) throw next;
    return next;
  };
  return {
    ...real,
    extractEmail: vi.fn(async (input: Parameters<typeof real.extractEmail>[0]) => {
      const out = respond(input, "main") as { items: import("@/lib/extract").Item[]; invoices: import("@/lib/extract").Invoice[] };
      const items = out.items.map((i) => real.verifyItem(i, input.sources, input.sentAt).item).filter((x): x is NonNullable<typeof x> => !!x);
      return { items, invoices: out.invoices.map((i) => real.verifyInvoice(i, input.sources)), dropped: [], summary: "", truncated: false };
    }),
    extractInvoicesOnly: vi.fn(async (input: Parameters<typeof real.extractInvoicesOnly>[0]) => {
      const out = respond(input, "money") as { invoices: import("@/lib/extract").Invoice[] };
      return (out.invoices ?? []).map((i) => real.verifyInvoice(i, input.sources));
    }),
  };
});

vi.mock("@/connectors/google", async () => {
  const real = await vi.importActual<typeof import("@/connectors/google")>("@/connectors/google");
  return {
    ...real,
    sendEmail: vi.fn(async (from: string, msg: { to: string; subject: string; text: string }) => {
      if (mail.sendFailures > 0) {
        mail.sendFailures--;
        throw new Error("Google 503 send: backend error");
      }
      mail.sent.push({ from, ...msg });
      return { id: "sent" };
    }),
    listMessageIds: vi.fn(async () => [...mail.list]),
    getMessage: vi.fn(async (_c: string, id: string) => {
      const f = mail.fail.get(id);
      if (f) throw new Error(f);
      const m = mail.messages.get(id);
      if (!m) throw new Error(`Google 404 https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}: not found`);
      return m;
    }),
  };
});

const tx = vi.hoisted(() => ({ fail: null as Error | null }));
vi.mock("@/lib/transcribe", async () => {
  const real = await vi.importActual<typeof import("@/lib/transcribe")>("@/lib/transcribe");
  return {
    ...real,
    transcribe: vi.fn(async () => {
      if (tx.fail) throw tx.fail;
      return "Scanned invoice text";
    }),
  };
});

vi.mock("@/connectors/vault", async () => {
  const real = await vi.importActual<typeof import("@/connectors/vault")>("@/connectors/vault");
  return { ...real, listConnections: vi.fn(async () => [{ id: CONN_ID, provider: "google", label: MAILBOX, meta: {}, lastOkAt: null, lastError: null }]) };
});

// ---- helpers --------------------------------------------------------------------------------
import { getDb, schema } from "@/db";
import { processParsed, ingest, AiServiceError, type ParsedEmail } from "./ingest";
import { processNewInvoices } from "./invoices";
import { getSetting } from "@/lib/settings";
import type { Connection } from "@/connectors/vault";

const CONN = { id: CONN_ID, provider: "google", label: MAILBOX, meta: {}, lastOkAt: null, lastError: null } as unknown as Connection;
const created = new Set<string>();

function parsed(id: string, subject: string, text: string, minutesAgo = 10): ParsedEmail {
  created.add(id);
  return { id, threadId: id, subject, from: "Accounts <accounts@track.example>", sentAt: new Date(Date.now() - minutesAgo * 60_000), snippet: "", text, files: [] };
}

function gmail(id: string, subject: string, text: string, minutesAgo = 10) {
  created.add(id);
  mail.messages.set(id, {
    id,
    threadId: id,
    internalDate: String(Date.now() - minutesAgo * 60_000),
    snippet: "",
    payload: { mimeType: "text/plain", headers: [{ name: "Subject", value: subject }, { name: "From", value: "Someone <someone@example.invalid>" }], body: { data: Buffer.from(text).toString("base64url"), size: text.length } },
  });
}

const BIG = {
  vendor: "Track Example SpA",
  amount: 500000,
  currency: "USD",
  amountQuote: "Total due: USD 500,000.00",
  invoiceNumber: "INV-2026-1187",
  issueDate: "2026-11-01",
  dueDate: "2026-11-10",
  billTo: "Earl Bamber Motorsport Ltd",
  kind: "invoice",
  finalNotice: false,
  sourceName: "email body",
  confidence: 95,
};
const BIG_TEXT = "Dear Earl,\nPlease find invoice INV-2026-1187 for the Monza test programme.\nTotal due: USD 500,000.00\nPayment due: 10 November 2026\nBill to: Earl Bamber Motorsport Ltd";

async function emailRow(id: string) {
  const db = await getDb();
  return (await db.select().from(schema.emails).where(eq(schema.emails.id, id)))[0];
}

async function wipe() {
  const db = await getDb();
  const ids = [...created];
  if (ids.length) {
    await db.delete(schema.invoices).where(inArray(schema.invoices.emailId, ids));
    await db.delete(schema.scheduleItems).where(inArray(schema.scheduleItems.emailId, ids));
    await db.execute(sql`delete from activity where detail->>'emailId' in ${ids}`);
  }
  await db.delete(schema.emails).where(eq(schema.emails.connectionId, CONN_ID));
  await db.delete(schema.alerts).where(or(like(schema.alerts.to, "%@example.invalid")));
  await db.delete(schema.settings).where(or(eq(schema.settings.key, `wm:${CONN_ID}`), eq(schema.settings.key, "ai:down"), like(schema.settings.key, "fetchfail:e2e-%"), eq(schema.settings.key, "lock:ingest"), eq(schema.settings.key, "lock:alerts"), eq(schema.settings.key, "alerts:lastSend"), eq(schema.settings.key, "alerts:watchingSince")));
  await db.insert(schema.settings).values({ key: "alerts:watchingSince", value: new Date(Date.now() - 5 * 86_400_000).toISOString() }).onConflictDoUpdate({ target: schema.settings.key, set: { value: new Date(Date.now() - 5 * 86_400_000).toISOString() } });
  ai.script.clear();
  ai.calls.length = 0;
  mail.sent.length = 0;
  mail.messages.clear();
  mail.list.length = 0;
  mail.fail.clear();
  mail.sendFailures = 0;
  tx.fail = null;
}

// ---- tests ----------------------------------------------------------------------------------
describe.skipIf(!process.env.INTEGRATION)("end to end", () => {
  beforeEach(wipe);
  afterAll(wipe);

  it("a $500,000 invoice is stored, verified and alerted once", async () => {
    ai.script.set("Invoice INV-2026-1187", [{ items: [], invoices: [BIG] }]);
    const res = await processParsed(CONN, parsed("e2e-500k", "Invoice INV-2026-1187", BIG_TEXT));
    expect(res).toEqual({ ok: true, items: 0, invoices: 1 });

    const row = await emailRow("e2e-500k");
    expect(row.status).toBe("done");
    expect(row.kinds).toContain("invoice");
    const db = await getDb();
    const [inv] = await db.select().from(schema.invoices).where(eq(schema.invoices.emailId, "e2e-500k"));
    expect(inv.verified).toBe(true);
    expect(inv.usdApprox).toBe(500000);

    expect(await processNewInvoices()).toBe(1);
    const alerts = mail.sent.filter((m) => m.to === "alerts@example.invalid");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].subject).toBe("Bill: Track Example SpA, USD 500,000, due Tue 10 Nov");
    expect(alerts[0].text).toContain("https://mail.google.com/");

    // Read again (a retry or a second copy of the same email): no second bill, no second alert.
    await processParsed(CONN, parsed("e2e-500k", "Invoice INV-2026-1187", BIG_TEXT));
    expect(await processNewInvoices()).toBe(0);
    expect(mail.sent.filter((m) => m.to === "alerts@example.invalid")).toHaveLength(1);
    expect(await db.select().from(schema.invoices).where(eq(schema.invoices.emailId, "e2e-500k"))).toHaveLength(1);
  });

  it("a small bill seen first as a normal invoice alerts when its final notice arrives", async () => {
    const small = { ...BIG, amount: 3000, amountQuote: "Total due: USD 3,000.00", dueDate: "2026-12-30", invoiceNumber: "INV-55" };
    ai.script.set("Invoice INV-55", [{ items: [], invoices: [small] }]);
    await processParsed(CONN, parsed("e2e-inv55", "Invoice INV-55", BIG_TEXT.replace("500,000.00", "3,000.00"), 60 * 24 * 3));
    expect(await processNewInvoices()).toBe(0); // small, not urgent

    ai.script.set("FINAL NOTICE INV-55", [{ items: [], invoices: [{ ...small, kind: "reminder", finalNotice: true }] }]);
    await processParsed(CONN, parsed("e2e-inv55-final", "FINAL NOTICE INV-55", BIG_TEXT.replace("500,000.00", "3,000.00")));
    expect(await processNewInvoices()).toBe(1);
    const a = mail.sent.filter((m) => m.to === "alerts@example.invalid");
    expect(a).toHaveLength(1);
    expect(a[0].subject).toMatch(/^FINAL NOTICE: Track Example SpA, USD 3,000/);
    const db = await getDb();
    expect(await db.select().from(schema.invoices).where(inArray(schema.invoices.emailId, ["e2e-inv55", "e2e-inv55-final"]))).toHaveLength(1); // still one bill
  });

  it("if Gmail refuses to send an alert, the bill is not marked alerted and the next run sends it", async () => {
    ai.script.set("Invoice INV-2026-1187", [{ items: [], invoices: [BIG] }]);
    await processParsed(CONN, parsed("e2e-sendfail", "Invoice INV-2026-1187", BIG_TEXT));
    mail.sendFailures = 2; // the bill alert and the ops message about it both fail
    expect(await processNewInvoices()).toBe(0);
    const db = await getDb();
    expect((await db.select().from(schema.invoices).where(eq(schema.invoices.emailId, "e2e-sendfail")))[0].alertedAt).toBeNull();
    expect(await getSetting<{ ok: boolean }>("alerts:lastSend")).toMatchObject({ ok: false });
    expect(await processNewInvoices()).toBe(1);
    expect(mail.sent.filter((m) => m.to === "alerts@example.invalid")).toHaveLength(1);
    expect(await getSetting<{ ok: boolean }>("alerts:lastSend")).toMatchObject({ ok: true });
  });

  it("an alert another run is still sending is not marked done here", async () => {
    ai.script.set("Invoice INV-2026-1187", [{ items: [], invoices: [BIG] }]);
    await processParsed(CONN, parsed("e2e-inflight", "Invoice INV-2026-1187", BIG_TEXT));
    const db = await getDb();
    const [inv] = await db.select().from(schema.invoices).where(eq(schema.invoices.emailId, "e2e-inflight"));
    await db.insert(schema.alerts).values({ key: `alert:invoice:${inv.fingerprint}:large`, to: "alerts@example.invalid", subject: "claimed" });
    expect(await processNewInvoices()).toBe(0);
    expect((await db.select().from(schema.invoices).where(eq(schema.invoices.id, inv.id)))[0].alertedAt).toBeNull();
    // The other run died mid-send: after 10 minutes the claim is taken over and the alert goes out.
    await db.update(schema.alerts).set({ sentAt: new Date(Date.now() - 11 * 60_000) }).where(eq(schema.alerts.key, `alert:invoice:${inv.fingerprint}:large`));
    expect(await processNewInvoices()).toBe(1);
  });

  it("a bill whose amount can't be confirmed word for word is still alerted, marked for checking", async () => {
    ai.script.set("Statement", [{ items: [], invoices: [{ ...BIG, amountQuote: "USD 50,000.00" }] }]);
    await processParsed(CONN, parsed("e2e-unverified", "Statement", BIG_TEXT.replace("500,000.00", "50,000.00")));
    expect(await processNewInvoices()).toBe(1);
    const a = mail.sent.find((m) => m.to === "alerts@example.invalid")!;
    expect(a.text).toContain("couldn't confirm the amount");
  });

  it("second net: if the first read finds no bill in a bill-looking email, a focused read finds it", async () => {
    ai.script.set("main:Invoice INV-2026-1187", [{ items: [], invoices: [] }]);
    ai.script.set("money:Invoice INV-2026-1187", [{ items: [], invoices: [BIG] }]);
    const res = await processParsed(CONN, parsed("e2e-net2", "Invoice INV-2026-1187", BIG_TEXT));
    expect(res).toEqual({ ok: true, items: 0, invoices: 1 });
    expect(ai.calls).toEqual(["main:Invoice INV-2026-1187", "money:Invoice INV-2026-1187"]);
  });

  it("when nothing is found in a bill-looking email it is flagged as a possible bill", async () => {
    ai.script.set("Invoice INV-2026-1187", [{ items: [], invoices: [] }]);
    await processParsed(CONN, parsed("e2e-possible", "Invoice INV-2026-1187", BIG_TEXT));
    expect((await emailRow("e2e-possible")).kinds).toContain("possible_invoice");
  });

  it("AI out of credit: the email keeps its place and nothing is lost", async () => {
    const credit = new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}');
    ai.script.set("Invoice INV-2026-1187", [credit, credit, { items: [], invoices: [BIG] }]);
    const p = parsed("e2e-credit", "Invoice INV-2026-1187", BIG_TEXT);
    await expect(processParsed(CONN, p)).rejects.toBeInstanceOf(AiServiceError);
    await expect(processParsed(CONN, p)).rejects.toBeInstanceOf(AiServiceError);
    const row = await emailRow("e2e-credit");
    expect(row.status).toBe("new");
    expect(row.attempts).toBe(0); // outages don't use up the email's retries
    expect(await getSetting("ai:down")).not.toBeNull();
    expect(mail.sent).toHaveLength(0); // no email per failed read: the watchdog reports the outage once

    // Credit is back.
    expect(await processParsed(CONN, p)).toEqual({ ok: true, items: 0, invoices: 1 });
    expect(await getSetting("ai:down")).toBeNull();
    expect((await emailRow("e2e-credit")).status).toBe("done");
  });

  it("an email that keeps failing is retried 3 times, then Autoploy gets one summary", async () => {
    const boom = new Error("AI output did not match schema");
    ai.script.set("Broken", [boom, boom, boom]);
    gmail("e2e-broken", "Broken", "some text");
    mail.list.push("e2e-broken");
    for (const want of ["retry", "retry", "failed"]) {
      await ingest();
      expect((await emailRow("e2e-broken")).status).toBe(want);
    }
    const ops = mail.sent.filter((m) => m.to === "ops@example.invalid" && m.subject.includes("Could not read 1 email"));
    expect(ops).toHaveLength(1);
    expect(ops[0].text).toContain("Broken");
  });

  it("rate limits and outages from the AI never use up an email's retries", async () => {
    const Anthropic = (await import("@anthropic-ai/sdk")).default;
    const limited = Anthropic.APIError.generate(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, "slow down", new Headers());
    ai.script.set("Busy", [limited, limited, limited, limited, { items: [], invoices: [] }]);
    gmail("e2e-busy", "Busy", "hello");
    mail.list.push("e2e-busy");
    for (let i = 0; i < 4; i++) await ingest();
    expect((await emailRow("e2e-busy")).status).toBe("new");
    expect((await emailRow("e2e-busy")).attempts).toBe(0);
    await ingest();
    expect((await emailRow("e2e-busy")).status).toBe("done");
  });

  it("if the AI is down while reading a scanned bill, the email waits instead of being marked done without it", async () => {
    tx.fail = new Error('529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}');
    const p = { ...parsed("e2e-scan", "Scanned bill", "See attached"), files: [{ id: "a1", name: "scan.jpg", mime: "image/jpeg", size: 70_000, load: async () => Buffer.alloc(70_000, 1) }] };
    await expect(processParsed(CONN, p)).rejects.toBeInstanceOf(AiServiceError);
    expect((await emailRow("e2e-scan")).status).toBe("new");
    tx.fail = null;
    expect((await processParsed(CONN, p)).ok).toBe(true);
    expect((await emailRow("e2e-scan")).status).toBe("done");
  });

  it("ingest reads newest first, and an email Gmail keeps refusing holds the watermark until it is recorded", async () => {
    gmail("e2e-n3", "Newest", "hello 3", 5);
    gmail("e2e-n2", "Middle", "hello 2", 10);
    gmail("e2e-n1", "Oldest", "hello 1", 15);
    mail.list.push("e2e-n3", "e2e-n2", "e2e-n1"); // Gmail lists newest first
    mail.fail.set("e2e-n2", "Google 500 https://gmail.googleapis.com/...: backend error");

    const wm = `wm:${CONN_ID}`;
    const r1 = await ingest();
    expect(ai.calls).toEqual(["main:Newest", "main:Oldest"]);
    expect(r1?.[0].leftForNextRun).toBe(1);
    expect(await getSetting(wm)).toBeNull(); // did not move past the unread email

    await ingest();
    expect(await getSetting(wm)).toBeNull();
    const r3 = await ingest(); // third failure: written to the ledger as failed and alerted
    expect((await emailRow("e2e-n2")).status).toBe("failed");
    const ops = mail.sent.filter((m) => m.subject.includes("Could not read 1 email"));
    expect(ops).toHaveLength(1);
    expect(ops[0].text).toContain("could not be fetched from Gmail");
    expect(r3?.[0].leftForNextRun).toBe(0);
    expect(await getSetting(wm)).not.toBeNull();
    expect(await getSetting("ingest:lastOk")).not.toBeNull();
  });

  it("an email deleted before it was read can't block the queue", async () => {
    gmail("e2e-del", "Deleted later", "bye", 5);
    mail.list.push("e2e-del");
    ai.script.set("Deleted later", [new Error('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}')]);
    await ingest(); // AI overloaded: stays waiting
    expect((await emailRow("e2e-del")).status).toBe("new");

    mail.messages.delete("e2e-del"); // deleted for good, and no longer listed
    mail.list.length = 0;
    ai.script.clear();
    const r = await ingest();
    expect((await emailRow("e2e-del")).status).toBe("gone");
    expect(r?.[0].leftForNextRun).toBe(0);
  });

  it("dates go in with the right day and time, checked against the text", async () => {
    const text = "Monza test, Friday 4 December\nFP1 09:00 - 10:30\nQualifying 15:00 - 15:20";
    ai.script.set("Monza timetable", [
      {
        items: [
          { title: "FP1 - Monza", kind: "session", start: "2026-12-04T09:00", end: "2026-12-04T10:30", allDay: false, timezone: "Europe/Rome", endTimezone: null, location: "Monza", sourceName: "email body", sourceQuote: "FP1 09:00 - 10:30", dateQuote: "Friday 4 December", confidence: 95 },
          { title: "Race - Monza", kind: "session", start: "2026-12-05T14:00", end: null, allDay: false, timezone: "Europe/Rome", endTimezone: null, location: "Monza", sourceName: "email body", sourceQuote: "Race 14:00", dateQuote: null, confidence: 95 },
        ],
        invoices: [],
      },
    ]);
    const res = await processParsed(CONN, parsed("e2e-dates", "Monza timetable", text));
    expect(res).toEqual({ ok: true, items: 1, invoices: 0 }); // the race isn't in the text: dropped
    const db = await getDb();
    const [it] = await db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.emailId, "e2e-dates")));
    expect(it.startAt.toISOString()).toBe("2026-12-04T08:00:00.000Z"); // 09:00 in Monza
    expect(it.status).toBe("new");
  });
});
