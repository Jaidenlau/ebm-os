import { and, eq, gte, inArray, isNotNull, or, sql, lt } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import { listConnections, type Connection } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { GoogleAuthError } from "@/connectors/google";
import { scannedMailboxes } from "./ingest";
import { getSetting, setSetting, withLease } from "@/lib/settings";
import { opsAlert } from "@/lib/alerts";
import { log } from "@/lib/activity";
import { env } from "@/lib/env";
import { ymdInZone } from "@/lib/verify";
import { AiServiceError, isAiServiceError } from "@/lib/ai-errors";
import { DEFAULT_STAFF, staffIn, ownWords, extractAsks, askFingerprint, addressOf, STAFF_DOMAIN, type Staff } from "@/lib/asks";

// "Waiting on": what Earl asked Andrew, Ben, Match and the rest for, and who hasn't come back to him.
// Guarantees, same as the inbox:
// - every email Earl sends is looked at once (ledger), oldest first, so a later email can refer back;
// - failures retry 3 times and are then reported, never dropped silently;
// - the watermark only moves when nothing before it is still waiting;
// - only one copy runs at a time.
// An answer is noticed when one of the people asked replies in the same email thread.

const MAX_ATTEMPTS = 3;
const OVERLAP_MS = 2 * 3600_000;

export async function staffList(): Promise<Staff[]> {
  return (await getSetting<Staff[]>("staff")) ?? DEFAULT_STAFF;
}

export function nameOf(email: string, staff: Staff[]): string {
  const known = staff.find((s) => s.email.toLowerCase() === email.toLowerCase());
  if (known) return known.name;
  const local = email.split("@")[0] ?? email;
  return local.charAt(0).toUpperCase() + local.slice(1);
}

export type SentEmail = { id: string; threadId: string; subject: string; to: string; cc: string; sentAt: Date; text: string };
export type SentReport = { mailbox: string; listed: number; toStaff: number; asks: number; failed: number; left: number }[];

export async function scanSent(opts: { budgetMs?: number; windowQuery?: string } = {}): Promise<SentReport | { stopped: string } | null> {
  const run = await withLease("asks", 3 * 60_000, async () => {
    try {
      return await scanSentLocked(opts);
    } catch (e) {
      if (e instanceof AiServiceError || isAiServiceError(e)) {
        console.error("[asks] stopped: AI unavailable:", (e as Error).message.slice(0, 200));
        return { stopped: "AI unavailable" };
      }
      throw e;
    }
  });
  return run.ran ? (run.result ?? null) : null;
}

async function scanSentLocked(opts: { budgetMs?: number; windowQuery?: string }): Promise<SentReport> {
  if (!process.env.SCAN_MAILBOXES) return [];
  const started = Date.now();
  const budget = opts.budgetMs ?? 4 * 60_000;
  const staff = await staffList();
  const report: SentReport = [];
  const db = await getDb();
  for (const conn of scannedMailboxes(await listConnections("google"))) {
    const r = { mailbox: conn.label, listed: 0, toStaff: 0, asks: 0, failed: 0, left: 0 };
    report.push(r);
    const wmKey = `wm-sent:${conn.id}`;
    const wm = (await getSetting<number>(wmKey)) ?? Date.now() - Number(process.env.ASKS_BACKFILL_DAYS ?? 14) * 86_400_000;
    const runStart = Date.now();
    const q = opts.windowQuery ?? `after:${Math.floor((wm - OVERLAP_MS) / 1000)}`;
    // Oldest first: "how about the other points?" can only be linked to a request already read.
    const ids = (await google.listMessageIds(conn.id, `in:sent ${q}`, 2000)).reverse();
    r.listed = ids.length;

    const known = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await db.select({ id: schema.sentMail.id, status: schema.sentMail.status }).from(schema.sentMail).where(inArray(schema.sentMail.id, ids.slice(i, i + 500)));
      rows.forEach((x) => known.set(x.id, x.status));
    }
    const todo = ids.filter((id) => !known.has(id) || ["new", "retry"].includes(known.get(id)!));
    let stoppedAt = -1;
    for (let i = 0; i < todo.length; i++) {
      if (Date.now() - started > budget) { stoppedAt = i; break; }
      const id = todo[i];
      let m: google.GmailMessage;
      try {
        m = await google.getMessage(conn.id, id);
      } catch (e) {
        if (e instanceof GoogleAuthError) throw e;
        if (/^Google 404 /.test((e as Error).message)) { await ledger(conn, { id, threadId: "", subject: "(deleted)", sentAt: new Date() }, { status: "skipped" }); continue; }
        r.failed++;
        await noteFailure(conn, id, (e as Error).message);
        continue;
      }
      const res = await processSent(conn, { id, threadId: m.threadId, subject: google.header(m, "subject") || "(no subject)", to: google.header(m, "to"), cc: google.header(m, "cc"), sentAt: new Date(Number(m.internalDate)), text: google.flatten(m).text }, staff);
      if (res.toStaff) r.toStaff++;
      r.asks += res.asks;
      if (res.error) r.failed++;
    }
    const pending = await db.select({ n: sql<number>`count(*)::int` }).from(schema.sentMail).where(and(eq(schema.sentMail.connectionId, conn.id), inArray(schema.sentMail.status, ["new", "retry"])));
    r.left = (stoppedAt >= 0 ? todo.length - stoppedAt : 0) + (pending[0]?.n ?? 0);
    if (!opts.windowQuery && r.left === 0) await setSetting(wmKey, runStart);
  }
  await setSetting("asks:lastOk", { at: new Date().toISOString(), report });
  return report;
}

async function ledger(conn: Connection, e: Pick<SentEmail, "id" | "threadId" | "subject" | "sentAt">, set: { status: string; attempts?: number; asks?: number; error?: string | null; scannedAt?: Date }) {
  const db = await getDb();
  await db
    .insert(schema.sentMail)
    .values({ id: e.id, connectionId: conn.id, threadId: e.threadId, subject: e.subject.slice(0, 300), sentAt: e.sentAt, ...set })
    .onConflictDoUpdate({ target: schema.sentMail.id, set });
}

async function attemptsOf(id: string): Promise<number> {
  const db = await getDb();
  const [row] = await db.select({ attempts: schema.sentMail.attempts }).from(schema.sentMail).where(eq(schema.sentMail.id, id));
  return row?.attempts ?? 0;
}

async function noteFailure(conn: Connection, id: string, msg: string) {
  const attempts = (await attemptsOf(id)) + 1;
  const final = attempts >= MAX_ATTEMPTS;
  await ledger(conn, { id, threadId: "", subject: "(could not be fetched from Gmail)", sentAt: new Date() }, { status: final ? "failed" : "retry", attempts, error: msg.slice(0, 500) });
  if (final) await opsAlert("asks-failed", "Could not read one of Earl's sent emails", `For the "Waiting on" list. Tried ${MAX_ATTEMPTS} times: ${msg.slice(0, 300)}\n${google.gmailLink(id)}`);
}

// One sent email: who it went to, what Earl asked them for, saved in one go with the ledger.
export async function processSent(conn: Connection, e: SentEmail, staff: Staff[]): Promise<{ toStaff: boolean; asks: number; error?: string; dropped?: { what: string; reason: string }[] }> {
  const db = await getDb();
  const people = staffIn(`${e.to}, ${e.cc}`, staff, [conn.label]);
  if (!people.length) {
    await ledger(conn, e, { status: "skipped", scannedAt: new Date() });
    return { toStaff: false, asks: 0 };
  }
  const attempts = (await attemptsOf(e.id)) + 1;
  await ledger(conn, e, { status: "new", attempts });
  try {
    const { own, earlier, forwarded } = ownWords(e.text);
    const open = e.threadId ? await db.select().from(schema.asks).where(and(eq(schema.asks.threadId, e.threadId), inArray(schema.asks.status, ["waiting", "replied"]))) : [];
    const found = await extractAsks({
      subject: e.subject, sentAt: e.sentAt, to: e.to, cc: e.cc, staff: people, own, earlier, forwarded,
      open: open.map((o) => ({ id: o.id, who: (o.people.length ? o.people : [o.person]).map((p) => nameOf(p, staff)).join(" + "), what: o.what, askedAt: o.askedAt })),
    });
    await db.transaction(async (tx) => {
      const fresh = found.asks.filter((a) => !a.sameAs);
      if (fresh.length) {
        await tx
          .insert(schema.asks)
          .values(fresh.map((a) => ({ id: randomUUID(), source: "email", emailId: e.id, threadId: e.threadId, subject: e.subject.slice(0, 300), person: a.people[0], people: a.people, what: a.what, quote: a.quote, fromForward: a.fromForward, dueDate: a.due, askedAt: e.sentAt, fingerprint: askFingerprint(e.id, a) })))
          .onConflictDoNothing();
      }
      // Asked again: back to waiting, and only an answer after this email counts. Reading the same
      // email twice does not count twice.
      for (const a of found.asks.filter((x) => x.sameAs)) {
        await tx
          .update(schema.asks)
          .set({ status: "waiting", chaseCount: sql`${schema.asks.chaseCount} + 1`, lastChasedAt: e.sentAt, ...(a.due ? { dueDate: a.due } : {}) })
          .where(and(eq(schema.asks.id, a.sameAs!), inArray(schema.asks.status, ["waiting", "replied"]), lt(sql`coalesce(${schema.asks.lastChasedAt}, ${schema.asks.askedAt})`, e.sentAt)));
      }
      await tx.update(schema.sentMail).set({ status: "done", asks: found.asks.length, error: null, scannedAt: new Date() }).where(eq(schema.sentMail.id, e.id));
    });
    if (found.asks.length) await log("system", "asks.email", { emailId: e.id, subject: e.subject, asks: found.asks.length, dropped: found.dropped.length });
    return { toStaff: true, asks: found.asks.length, dropped: found.dropped };
  } catch (err) {
    const msg = (err as Error).message;
    if (err instanceof GoogleAuthError) throw err;
    if (err instanceof AiServiceError || isAiServiceError(err)) {
      await ledger(conn, e, { status: "new", attempts: attempts - 1, error: msg.slice(0, 300) });
      throw new AiServiceError(msg);
    }
    const final = attempts >= MAX_ATTEMPTS;
    await ledger(conn, e, { status: final ? "failed" : "retry", attempts, error: msg.slice(0, 500) });
    if (final) await opsAlert("asks-failed", "Could not read one of Earl's sent emails", `For the "Waiting on" list. "${e.subject.slice(0, 80)}" tried ${MAX_ATTEMPTS} times: ${msg.slice(0, 300)}\n${google.gmailLink(e.id)}`);
    console.error(`[asks] ${e.id} failed: ${msg}`);
    return { toStaff: true, asks: 0, error: msg };
  }
}

const unescape = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// Someone it was asked of wrote back in the same thread, after Earl last asked: they've answered.
export async function markReplies(): Promise<number> {
  const db = await getDb();
  const open = await db.select().from(schema.asks).where(and(eq(schema.asks.status, "waiting"), isNotNull(schema.asks.threadId)));
  if (!open.length) return 0;
  const threads = [...new Set(open.map((a) => a.threadId!).filter(Boolean))];
  const mail: { id: string; threadId: string; from: string; receivedAt: Date; snippet: string }[] = [];
  for (let i = 0; i < threads.length; i += 500) {
    mail.push(...(await db.select({ id: schema.emails.id, threadId: schema.emails.threadId, from: schema.emails.from, receivedAt: schema.emails.receivedAt, snippet: schema.emails.snippet }).from(schema.emails).where(inArray(schema.emails.threadId, threads.slice(i, i + 500)))));
  }
  let n = 0;
  for (const a of open) {
    const since = (a.lastChasedAt ?? a.askedAt).getTime();
    const who = new Set((a.people.length ? a.people : [a.person]).map((p) => p.toLowerCase()));
    const reply = mail.filter((m) => m.threadId === a.threadId && m.receivedAt.getTime() > since && who.has(addressOf(m.from))).sort((x, y) => x.receivedAt.getTime() - y.receivedAt.getTime())[0];
    if (!reply) continue;
    const r = await db
      .update(schema.asks)
      .set({ status: "replied", repliedAt: reply.receivedAt, replyEmailId: reply.id, replyFrom: addressOf(reply.from), replySnippet: unescape(reply.snippet).slice(0, 300) })
      .where(and(eq(schema.asks.id, a.id), eq(schema.asks.status, "waiting")))
      .returning({ id: schema.asks.id });
    n += r.length;
  }
  return n;
}

// What Earl does on the page.
export async function setAskStatus(id: string, op: "done" | "drop" | "reopen" | "still_waiting") {
  const db = await getDb();
  const now = new Date();
  if (op === "done" || op === "drop") {
    await db.update(schema.asks).set({ status: op === "done" ? "done" : "dropped", closedAt: now }).where(eq(schema.asks.id, id));
  } else if (op === "still_waiting") {
    // The answer didn't settle it: keep waiting, and only a newer answer counts.
    await db.update(schema.asks).set({ status: "waiting", closedAt: null, lastChasedAt: now }).where(eq(schema.asks.id, id));
  } else {
    await db
      .update(schema.asks)
      .set({ status: sql`case when ${schema.asks.repliedAt} is not null and ${schema.asks.repliedAt} > coalesce(${schema.asks.lastChasedAt}, ${schema.asks.askedAt}) then 'replied' else 'waiting' end`, closedAt: null })
      .where(eq(schema.asks.id, id));
  }
  await log("earl", `ask.${op}`, { id });
}

export async function addAsk(input: { people: string[]; what: string; due: string | null }) {
  const people = input.people.map((p) => p.trim().toLowerCase()).filter(Boolean);
  const what = input.what.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!people.length || !what) throw new Error("Pick who and say what");
  const due = input.due && /^\d{4}-\d{2}-\d{2}$/.test(input.due) ? input.due : null;
  const db = await getDb();
  const id = randomUUID();
  await db.insert(schema.asks).values({ id, source: "manual", person: people[0], people, what, dueDate: due, askedAt: new Date(), fingerprint: `manual:${id}` });
  await log("earl", "ask.add", { id, people, what });
  return id;
}

export type AskRow = typeof schema.asks.$inferSelect;

// For the page: everything still open, plus what was answered or closed in the last two weeks.
export async function asksForPage(now = new Date()): Promise<AskRow[]> {
  const db = await getDb();
  const since = new Date(now.getTime() - 14 * 86_400_000);
  return db
    .select()
    .from(schema.asks)
    .where(or(eq(schema.asks.status, "waiting"), and(eq(schema.asks.status, "replied"), gte(schema.asks.repliedAt, since)), and(eq(schema.asks.status, "done"), gte(schema.asks.closedAt, since))))
    .orderBy(schema.asks.askedAt);
}

export const daysSince = (d: Date, now = new Date()) => Math.max(0, Math.floor((now.getTime() - d.getTime()) / 86_400_000));

// One line per person for the brief: "Andrew: 3, oldest 5 days, 1 overdue".
export async function waitingSummary(now = new Date()) {
  const db = await getDb();
  const staff = await staffList();
  const today = ymdInZone(now, env.timezone);
  const rows = (await db.select().from(schema.asks).where(eq(schema.asks.status, "waiting"))).filter((r) => r.source !== "expiry"); // car parts have their own brief line
  const byPerson = new Map<string, AskRow[]>();
  for (const r of rows) byPerson.set(r.person, [...(byPerson.get(r.person) ?? []), r]);
  const people = [...byPerson.entries()].map(([email, list]) => ({
    name: nameOf(email, staff),
    count: list.length,
    oldestDays: Math.max(...list.map((a) => daysSince(a.askedAt, now))),
    overdue: list.filter((a) => a.dueDate && a.dueDate < today).length,
  }));
  people.sort((a, b) => b.overdue - a.overdue || b.oldestDays - a.oldestDays);
  const replied = await db.select({ n: sql<number>`count(*)::int` }).from(schema.asks).where(and(eq(schema.asks.status, "replied"), gte(schema.asks.repliedAt, new Date(now.getTime() - 24 * 3600_000))));
  return { people, repliedToday: replied[0]?.n ?? 0 };
}

export { STAFF_DOMAIN };

// Earl chased these (WhatsApp or email): counted, and only an answer after now closes them.
export async function markChased(ids: string[]) {
  if (!ids.length) return 0;
  const db = await getDb();
  const r = await db
    .update(schema.asks)
    .set({ status: "waiting", chaseCount: sql`${schema.asks.chaseCount} + 1`, lastChasedAt: new Date() })
    .where(and(inArray(schema.asks.id, ids), inArray(schema.asks.status, ["waiting", "replied"])))
    .returning({ id: schema.asks.id });
  await log("earl", "ask.chase", { ids });
  return r.length;
}

// A team member's WhatsApp number, so the chase opens straight in their chat.
export async function setStaffPhone(email: string, name: string, phone: string) {
  const list = [...(await staffList())];
  const e = email.toLowerCase();
  const clean = phone.replace(/[^\d+]/g, "");
  const i = list.findIndex((s) => s.email.toLowerCase() === e);
  if (i >= 0) list[i] = { ...list[i], phone: clean || undefined };
  else list.push({ name, email: e, phone: clean || undefined });
  await setSetting("staff", list);
  await log("earl", "staff.phone", { email: e });
}

// Hand open tasks to someone else (e.g. a car part from Andrew to Ben).
export async function reassign(ids: string[], email: string) {
  if (!ids.length) return;
  const db = await getDb();
  await db.update(schema.asks).set({ person: email.toLowerCase(), people: [email.toLowerCase()] }).where(and(inArray(schema.asks.id, ids), inArray(schema.asks.status, ["waiting", "replied"])));
  await log("earl", "ask.reassign", { ids, to: email });
}
