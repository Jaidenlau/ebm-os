import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import * as google from "@/connectors/google";
import { GoogleAuthError } from "@/connectors/google";
import { getSetting, setSetting, withLease } from "@/lib/settings";
import { log } from "@/lib/activity";
import { AiServiceError, isAiServiceError } from "@/lib/ai-errors";
import { isAutomated, triageEmail, draftReply, type Triage } from "@/lib/triage";
import { ownWords, addressOf } from "@/lib/asks";
import { staffList } from "./asks";

// "Needs you": every email read by EBM OS gets a priority, a reason and next steps. Same guarantees as the
// rest: every email in the window is triaged; one that can't be read after 3 tries is shown as P2
// "couldn't read, open it" instead of disappearing; the AI being down stops the run and nothing is lost.

const MAX_ATTEMPTS = 3;

type Row = { id: string; connectionId: string; threadId: string; from: string; subject: string; receivedAt: Date; kinds: string[]; attachments: { name: string }[] };

export async function triageNew(opts: { budgetMs?: number; max?: number; hours?: number } = {}) {
  const run = await withLease("triage", 3 * 60_000, async () => {
    try {
      return await triageLocked(opts);
    } catch (e) {
      if (e instanceof AiServiceError || isAiServiceError(e)) return { stopped: "AI unavailable" };
      throw e;
    }
  });
  return run.ran ? run.result : null;
}

async function triageLocked(opts: { budgetMs?: number; max?: number; hours?: number }) {
  const started = Date.now();
  const budget = opts.budgetMs ?? 3 * 60_000;
  const db = await getDb();
  const since = new Date(Date.now() - (opts.hours ?? Number(process.env.TRIAGE_BACKFILL_HOURS ?? 72)) * 3600_000);
  const rows: Row[] = await db
    .select({ id: schema.emails.id, connectionId: schema.emails.connectionId, threadId: schema.emails.threadId, from: schema.emails.from, subject: schema.emails.subject, receivedAt: schema.emails.receivedAt, kinds: schema.emails.kinds, attachments: schema.emails.attachments })
    .from(schema.emails)
    .leftJoin(schema.emailTriage, eq(schema.emailTriage.emailId, schema.emails.id))
    .where(and(isNull(schema.emailTriage.emailId), gte(schema.emails.receivedAt, since), inArray(schema.emails.status, ["done", "failed"]), sql`${schema.emails.threadId} <> ''`))
    .orderBy(desc(schema.emails.receivedAt))
    .limit(opts.max ?? 80);
  const out = { todo: rows.length, ai: 0, rule: 0, failed: 0, p1: 0 };
  if (!rows.length) return out;
  const contacts = await repliedContacts();
  for (const r of rows) {
    if (Date.now() - started > budget) break;
    if (isAutomated(r.from, r.subject)) {
      await save(r, { priority: "P3", needsYou: false, why: r.kinds.includes("invoice") ? "A bill from an automated sender (tracked in Bill Status)" : "Automated email", actions: r.kinds.includes("invoice") ? [{ label: "See the bill", kind: "pay", who: null }] : [], dueDate: null }, "rule");
      out.rule++;
      continue;
    }
    try {
      const t = await triageOne(r, contacts);
      await save(r, t, "ai");
      out.ai++;
      if (t.priority === "P1") out.p1++;
    } catch (e) {
      if (e instanceof GoogleAuthError || e instanceof AiServiceError || isAiServiceError(e)) throw e;
      const msg = (e as Error).message;
      if (/^Google 404 /.test(msg)) { await save(r, { priority: "P3", needsYou: false, why: "Deleted from Gmail", actions: [], dueDate: null }, "rule"); continue; }
      out.failed++;
      const key = `triage:fail:${r.id}`;
      const n = ((await getSetting<number>(key)) ?? 0) + 1;
      if (n >= MAX_ATTEMPTS) {
        await save(r, { priority: "P2", needsYou: true, why: "EBM OS couldn't read this one. Worth opening yourself.", actions: [{ label: "Open the email", kind: "read", who: null }], dueDate: null }, "rule");
        await setSetting(key, null);
      } else await setSetting(key, n);
      console.error(`[triage] ${r.id} failed: ${msg.slice(0, 200)}`);
    }
  }
  await setSetting("triage:lastOk", { at: new Date().toISOString(), ...out });
  return out;
}

async function triageOne(r: Row, contacts: string[]): Promise<Triage> {
  const m = await google.getMessage(r.connectionId, r.id);
  const { own, earlier } = ownWords(google.flatten(m).text);
  const found: string[] = [];
  if (r.kinds.includes("invoice")) found.push("a bill (already tracked in Bill Status, alerts and Hubdoc)");
  if (r.kinds.includes("schedule")) found.push("dates (already added to his EBM OS calendar)");
  return triageEmail({ from: r.from, to: google.header(m, "to"), subject: r.subject, receivedAt: r.receivedAt, text: own.slice(0, 4000), earlier: earlier.slice(0, 1500), attachments: r.attachments.map((a) => a.name), found, contacts });
}

async function save(r: Row, t: Triage, source: "ai" | "rule") {
  const db = await getDb();
  await db
    .insert(schema.emailTriage)
    .values({ emailId: r.id, connectionId: r.connectionId, threadId: r.threadId, receivedAt: r.receivedAt, from: r.from, subject: r.subject.slice(0, 300), priority: t.priority, needsYou: t.needsYou, why: t.why, actions: t.actions, dueDate: t.dueDate, source, status: t.priority === "P3" ? "done" : "open", closedAt: t.priority === "P3" ? new Date() : null })
    .onConflictDoNothing();
}

// The people Earl actually writes back to: the best sign of who matters.
export async function repliedContacts(limit = 25): Promise<string[]> {
  const db = await getDb();
  const res = await db.execute(sql`select e.from_addr as f, count(distinct e.thread_id)::int as n from emails e join sent_mail s on s.thread_id = e.thread_id and s.sent_at > e.received_at group by e.from_addr order by n desc limit ${limit}`);
  return (res.rows as { f: string }[]).map((x) => x.f.replace(/"/g, "").trim());
}

// He answered it himself: off the list.
export async function closeReplied(): Promise<number> {
  const db = await getDb();
  const r = await db.execute(sql`update email_triage t set status = 'replied', closed_at = s.sent_at from sent_mail s where s.thread_id = t.thread_id and s.sent_at > t.received_at and t.status = 'open' returning t.email_id`);
  return r.rows.length;
}

export type TriageRow = typeof schema.emailTriage.$inferSelect;

// Open P1/P2 from the last two weeks, plus what was closed in the last two days, and who on the team
// has already answered in the same thread.
export async function needsYouForPage(now = new Date()) {
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.emailTriage)
    .where(and(inArray(schema.emailTriage.priority, ["P1", "P2"]), or(and(eq(schema.emailTriage.status, "open"), gte(schema.emailTriage.receivedAt, new Date(now.getTime() - 14 * 86_400_000))), gte(schema.emailTriage.closedAt, new Date(now.getTime() - 2 * 86_400_000)))))
    .orderBy(desc(schema.emailTriage.receivedAt));
  const staff = await staffList();
  const staffEmails = new Map(staff.map((s) => [s.email.toLowerCase(), s.name]));
  const threads = [...new Set(rows.filter((r) => r.status === "open").map((r) => r.threadId))];
  const later = threads.length ? await db.select({ threadId: schema.emails.threadId, from: schema.emails.from, receivedAt: schema.emails.receivedAt }).from(schema.emails).where(inArray(schema.emails.threadId, threads)) : [];
  const counts = await db.select({ p: schema.emailTriage.priority, n: sql<number>`count(*)::int` }).from(schema.emailTriage).where(gte(schema.emailTriage.receivedAt, new Date(now.getTime() - 86_400_000))).groupBy(schema.emailTriage.priority);
  return {
    rows: rows.map((r) => {
      const team = later.filter((m) => m.threadId === r.threadId && m.receivedAt > r.receivedAt && staffEmails.has(addressOf(m.from))).map((m) => staffEmails.get(addressOf(m.from))!);
      return { ...r, teamReplied: [...new Set(team)] };
    }),
    last24h: Object.fromEntries(counts.map((c) => [c.p, c.n])) as Record<string, number>,
  };
}

export async function setTriageStatus(emailId: string, status: "done" | "dismissed" | "open") {
  const db = await getDb();
  await db.update(schema.emailTriage).set({ status, closedAt: status === "open" ? null : new Date() }).where(eq(schema.emailTriage.emailId, emailId));
  await log("earl", `needs.${status}`, { emailId });
}

// A few of Earl's own emails, so drafts sound like him. Refreshed weekly.
async function styleSamples(connectionId: string): Promise<string[]> {
  const cached = await getSetting<{ at: string; samples: string[] }>("style:samples");
  if (cached && Date.now() - Date.parse(cached.at) < 7 * 86_400_000 && cached.samples.length >= 3) return cached.samples;
  const ids = await google.listMessageIds(connectionId, "in:sent newer_than:60d", 40);
  const samples: string[] = [];
  for (const id of ids) {
    if (samples.length >= 6) break;
    const m = await google.getMessage(connectionId, id).catch(() => null);
    if (!m) continue;
    const { own } = ownWords(google.flatten(m).text);
    if (own.length >= 60 && own.length <= 700) samples.push(own);
  }
  if (samples.length) await setSetting("style:samples", { at: new Date().toISOString(), samples });
  return samples;
}

// One tap: a reply in his voice, or a hand-over note to someone on the team. Never sent by EBM OS:
// he copies it, or opens it ready in Gmail.
export async function draftFor(emailId: string, opts: { delegateTo?: string | null; intent?: string | null } = {}) {
  const db = await getDb();
  const [t] = await db.select().from(schema.emailTriage).where(eq(schema.emailTriage.emailId, emailId));
  if (!t) throw new Error("email not found");
  const m = await google.getMessage(t.connectionId, emailId);
  const { own, earlier } = ownWords(google.flatten(m).text);
  const samples = await styleSamples(t.connectionId);
  const body = await draftReply(samples, { from: t.from, subject: t.subject, text: own.slice(0, 5000), earlier, intent: opts.intent ?? null, delegateTo: opts.delegateTo ?? null });
  await db.update(schema.emailTriage).set({ draft: body }).where(eq(schema.emailTriage.emailId, emailId));
  const staff = await staffList();
  const to = opts.delegateTo ? staff.find((s) => s.name.toLowerCase() === opts.delegateTo!.toLowerCase())?.email ?? "" : addressOf(t.from);
  const subject = opts.delegateTo ? `Fwd: ${t.subject}` : /^re:/i.test(t.subject) ? t.subject : `Re: ${t.subject}`;
  const mailbox = t.connectionId.replace(/^google:/, "");
  const compose = `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailbox)}&view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  await log("earl", opts.delegateTo ? "needs.delegate-draft" : "needs.reply-draft", { emailId });
  return { body, to, subject, compose, emailLink: google.gmailLink(emailId) };
}

// Put the deadline in his EBM OS calendar (never his Google Calendar).
export async function addDueToCalendar(emailId: string) {
  const db = await getDb();
  const [t] = await db.select().from(schema.emailTriage).where(eq(schema.emailTriage.emailId, emailId));
  if (!t?.dueDate) throw new Error("no date in this email");
  const id = randomUUID();
  const start = new Date(t.dueDate + "T00:00:00Z");
  await db.insert(schema.scheduleItems).values({ id, emailId, connectionId: t.connectionId, title: t.why.slice(0, 120), kind: "deadline", startAt: start, endAt: null, allDay: true, timezone: "UTC", sourceName: "Needs you", sourceQuote: "", sourceLink: google.gmailLink(emailId), confidence: 100, fingerprint: `needs:${emailId}`, status: "added", source: "manual", confirmedAt: new Date() }).onConflictDoNothing();
  await log("earl", "needs.calendar", { emailId, date: t.dueDate });
  return t.dueDate;
}

// For the brief: the P1s still open.
export async function openP1(limit = 6) {
  const db = await getDb();
  return db.select().from(schema.emailTriage).where(and(eq(schema.emailTriage.priority, "P1"), eq(schema.emailTriage.status, "open"), gte(schema.emailTriage.receivedAt, new Date(Date.now() - 7 * 86_400_000)))).orderBy(desc(schema.emailTriage.receivedAt)).limit(limit);
}
