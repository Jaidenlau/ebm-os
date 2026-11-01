import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import { listConnections, type Connection } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { GoogleAuthError } from "@/connectors/google";
import { readAttachment } from "@/lib/docs";
import { extractEmail, extractInvoicesOnly, fingerprint, invoiceFingerprint, toInstant, type Source, type FoundItem, type FoundInvoice } from "@/lib/extract";
import { isScannedMailbox, toUsd } from "@/lib/verify";
import { getSetting, setSetting, withLease } from "@/lib/settings";
import { opsAlert } from "@/lib/alerts";
import { log } from "@/lib/activity";
import { env } from "@/lib/env";
import { AiServiceError, isAiServiceError } from "@/lib/ai-errors";

// The ingest job. Guarantees:
// 1. Only mailboxes on the SCAN_MAILBOXES allowlist are read (fail closed).
// 2. Every message in the window is listed (full pagination), recorded in the ledger, and processed.
// 3. Failures retry up to 3 times, then raise an alert. Nothing is skipped silently.
// 4. The watermark only moves forward once everything before it is done.
// 5. Only one copy runs at a time (lease lock), so deploy overlaps can't double-process.

const MAX_ATTEMPTS = 3;

export { AiServiceError, isAiServiceError };
const OVERLAP_MS = 2 * 3600_000;

export type IngestReport = { mailbox: string; listed: number; processed: number; failed: number; items: number; invoices: number; leftForNextRun: number }[];

export function scannedMailboxes(conns: Connection[]): Connection[] {
  return conns.filter((c) => c.provider === "google" && isScannedMailbox(c.label));
}

export async function ingest(opts: { dryRun?: boolean; budgetMs?: number; windowQuery?: string; onlyMessageId?: string } = {}): Promise<IngestReport | null> {
  const run = await withLease("ingest", 3 * 60_000, async () => {
    try {
      return await ingestLocked(opts);
    } catch (e) {
      if (e instanceof AiServiceError) {
        console.error("[ingest] stopped: AI unavailable:", (e as Error).message.slice(0, 200));
        return [];
      }
      throw e;
    }
  });
  return run.ran ? (run.result ?? []) : null;
}

async function ingestLocked(opts: { dryRun?: boolean; budgetMs?: number; windowQuery?: string; onlyMessageId?: string }): Promise<IngestReport> {
  if (!process.env.SCAN_MAILBOXES) {
    await opsAlert("no-allowlist", "Scanning is off: SCAN_MAILBOXES is not set", "No mailbox will be read until SCAN_MAILBOXES lists the principal's address.");
    return [];
  }
  const started = Date.now();
  const budget = opts.budgetMs ?? 20 * 60_000;
  const report: IngestReport = [];
  for (const conn of scannedMailboxes(await listConnections("google"))) {
    const r = { mailbox: conn.label, listed: 0, processed: 0, failed: 0, items: 0, invoices: 0, leftForNextRun: 0 };
    report.push(r);
    const wmKey = `wm:${conn.id}`;
    const backfillDays = Number(process.env.BACKFILL_DAYS ?? 30);
    const wm = (await getSetting<number>(wmKey)) ?? Date.now() - backfillDays * 86_400_000;
    const runStart = Date.now();

    let ids: string[];
    if (opts.onlyMessageId) ids = [opts.onlyMessageId];
    else {
      const q = opts.windowQuery ?? `after:${Math.floor((wm - OVERLAP_MS) / 1000)}`;
      ids = await google.listMessageIds(conn.id, `${q} -in:sent -in:drafts -in:chats`, 10_000);
    }
    r.listed = ids.length;

    const db = await getDb();
    const known = new Map<string, { status: string; attempts: number }>();
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await db.select({ id: schema.emails.id, status: schema.emails.status, attempts: schema.emails.attempts }).from(schema.emails).where(inArray(schema.emails.id, ids.slice(i, i + 500)));
      rows.forEach((x) => known.set(x.id, x));
    }
    // Newest first (Gmail's order), so a fresh bill is read within minutes even while a backlog is worked off.
    const todo = ids.filter((id) => {
      const k = known.get(id);
      return opts.onlyMessageId ? true : !k || k.status === "new" || k.status === "retry";
    });
    // Emails still waiting that Gmail no longer lists (moved to spam or bin, or deleted): finish them too,
    // so they can never block the queue.
    if (!opts.onlyMessageId && !opts.windowQuery) {
      const listed = new Set(ids);
      const waiting = await db.select({ id: schema.emails.id }).from(schema.emails).where(and(eq(schema.emails.connectionId, conn.id), inArray(schema.emails.status, ["new", "retry"])));
      for (const w of waiting) if (!listed.has(w.id)) todo.push(w.id);
    }

    let stoppedEarly = false;
    let unfetched = 0;
    const gaveUp: string[] = [];
    try {
      for (const id of todo) {
        if (Date.now() - started > budget) { stoppedEarly = true; break; }
        const res: ProcessResult = await processMessage(conn, id, { dryRun: opts.dryRun }).catch(async (e) => {
          if (e instanceof GoogleAuthError || isAiServiceError(e)) throw e; // stop the run; the watchdog shouts
          const msg = (e as Error).message;
          const recorded = !opts.dryRun && (await noteFetchFailure(conn, id, msg));
          if (!opts.dryRun && !recorded) unfetched++;
          return { ok: false as const, error: msg, gaveUp: recorded ? `(could not be fetched from Gmail): ${msg.slice(0, 120)}\n  ${google.gmailLink(id)}` : undefined };
        });
        if (res.ok) { r.processed++; r.items += res.items; r.invoices += res.invoices; }
        else {
          r.failed++;
          console.error(`[ingest] ${conn.label} ${id} failed: ${res.error}`);
          if (res.gaveUp) gaveUp.push(res.gaveUp);
        }
      }
    } finally {
      // One message per hour listing every email given up on, never one email per failure.
      if (gaveUp.length) await opsAlert("emails-failed", `Could not read ${gaveUp.length} email${gaveUp.length > 1 ? "s" : ""}`, `Each was tried ${MAX_ATTEMPTS} times. Open them and check by hand:\n\n- ${gaveUp.slice(0, 20).join("\n- ")}`, true);
    }
    const pending = await db.select({ n: sql<number>`count(*)::int` }).from(schema.emails).where(and(eq(schema.emails.connectionId, conn.id), inArray(schema.emails.status, ["new", "retry"])));
    // An email that could not even be fetched has no ledger row yet, so it is counted here: the watermark
    // must not move past it.
    r.leftForNextRun = (stoppedEarly ? todo.length - r.processed - r.failed : 0) + (pending[0]?.n ?? 0) + unfetched;
    // Move the watermark only when nothing in the window is still waiting.
    if (!opts.dryRun && !opts.onlyMessageId && !opts.windowQuery && r.leftForNextRun === 0) await setSetting(wmKey, runStart);
  }
  if (!opts.dryRun) await setSetting("ingest:lastOk", { at: new Date().toISOString(), report });
  return report;
}

// An email that fails before it reaches the ledger (Gmail keeps erroring on it) is retried on every run.
// After 3 runs it is written to the ledger as failed and Autoploy is alerted with the Gmail link, so it
// is never dropped silently. Returns true once it has been recorded as failed.
async function noteFetchFailure(conn: Connection, id: string, msg: string): Promise<boolean> {
  const key = `fetchfail:${id}`;
  const n = ((await getSetting<number>(key)) ?? 0) + 1;
  if (n < MAX_ATTEMPTS) {
    await setSetting(key, n);
    return false;
  }
  const db = await getDb();
  await db
    .insert(schema.emails)
    .values({ id, connectionId: conn.id, threadId: "", from: "", subject: "(could not be fetched from Gmail)", receivedAt: new Date(), status: "failed", attempts: n, error: msg.slice(0, 500) })
    .onConflictDoUpdate({ target: schema.emails.id, set: { status: "failed", attempts: n, error: msg.slice(0, 500) } });
  await setSetting(key, null);
  return true;
}

const INVOICE_HINT = /\b(invoice|inv[\s#.-]?\d|tax invoice|bill(?:ing)?\b|statement of account|account statement|remittance|payment (?:due|request|reminder|overdue|advice)|amount (?:due|payable)|balance due|due date|overdue|past due|final notice|pro-?forma|factura|fattura|facture|rechnung|quotation)/i;
const INVOICE_FILE = /(inv|invoice|bill|statement|factura|fattura|facture|rechnung|receipt|quote)/i;

export function invoiceSignals(subject: string, body: string, attachmentNames: string[]): boolean {
  return INVOICE_HINT.test(subject) || INVOICE_HINT.test(body.slice(0, 6000)) || attachmentNames.some((n) => INVOICE_FILE.test(n));
}

export type ParsedEmail = {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  sentAt: Date;
  snippet: string;
  text: string;
  files: { id: string; name: string; mime: string; size: number; load: () => Promise<Buffer> }[];
};

// Fetch from Gmail, then hand over to the same processing used by tests.
export async function processMessage(conn: Connection, id: string, opts: { dryRun?: boolean } = {}) {
  let m: Awaited<ReturnType<typeof google.getMessage>>;
  try {
    m = await google.getMessage(conn.id, id);
  } catch (e) {
    if (/^Google 404 /.test((e as Error).message)) {
      // Deleted for good before it could be read: nothing left to read, and it must not hold up the queue.
      if (!opts.dryRun) await (await getDb()).update(schema.emails).set({ status: "gone", error: "deleted from Gmail before it was read" }).where(eq(schema.emails.id, id));
      return { ok: true as const, items: 0, invoices: 0 };
    }
    throw e;
  }
  const { text, attachments } = google.flatten(m);
  return processParsed(
    conn,
    {
      id,
      threadId: m.threadId,
      subject: google.header(m, "subject") || "(no subject)",
      from: google.header(m, "from"),
      sentAt: new Date(Number(m.internalDate)),
      snippet: m.snippet,
      text,
      files: attachments.map((a) => ({ ...a, load: () => google.getAttachment(conn.id, id, a.id) })),
    },
    opts,
  );
}

export type ProcessResult = { ok: true; items: number; invoices: number } | { ok: false; error: string; gaveUp?: string };

export async function processParsed(conn: Connection, p: ParsedEmail, opts: { dryRun?: boolean } = {}): Promise<ProcessResult> {
  const db = await getDb();
  const { id, subject, from, sentAt, text } = p;
  const attachments = p.files.map(({ id: aid, name, mime, size }) => ({ id: aid, name, mime, size }));

  const [prev] = await db.select({ attempts: schema.emails.attempts }).from(schema.emails).where(eq(schema.emails.id, id));
  const attempts = (prev?.attempts ?? 0) + 1;
  if (!opts.dryRun) {
    await db
      .insert(schema.emails)
      .values({ id, connectionId: conn.id, threadId: p.threadId, from, subject, receivedAt: sentAt, snippet: p.snippet, attachments, status: "new", attempts })
      .onConflictDoUpdate({ target: schema.emails.id, set: { attempts } });
  }

  try {
    const sources: Source[] = [{ name: "email body", text }];
    const notes: string[] = [];
    for (const a of p.files) {
      const buf = await a.load();
      const r = await readAttachment(buf, a.name, a.mime);
      sources.push(...r.docs.map((d) => ({ name: d.name, text: d.text, transcribed: d.transcribed })));
      notes.push(...r.notes);
    }

    const ex = await extractEmail({ subject, from, sentAt, sources });
    if (!opts.dryRun) await setSetting("ai:down", null);
    if (ex.truncated) notes.push("Very long email: only the first part was read");
    const kinds: string[] = [];
    let invoices = ex.invoices;
    if (!invoices.length && invoiceSignals(subject, text, attachments.map((a) => a.name))) {
      invoices = await extractInvoicesOnly({ subject, from, sentAt, sources });
      if (!invoices.length) kinds.push("possible_invoice");
    }
    if (ex.items.length) kinds.push("schedule");
    if (invoices.length) kinds.push("invoice");

    if (opts.dryRun) {
      printDry(subject, from, sources, ex.items, invoices, ex.dropped, notes);
      return { ok: true, items: ex.items.length, invoices: invoices.length };
    }

    await saveItems(conn, id, sentAt, ex.items);
    await saveInvoices(id, sentAt, invoices);
    await db.update(schema.emails).set({ status: "done", error: null, kinds, notes, scannedAt: new Date() }).where(eq(schema.emails.id, id));
    await log("system", "scan.email", { emailId: id, subject, items: ex.items.length, invoices: invoices.length, dropped: ex.dropped.length });
    return { ok: true, items: ex.items.length, invoices: invoices.length };
  } catch (e) {
    if (e instanceof GoogleAuthError) throw e;
    const msg = (e as Error).message;
    if (isAiServiceError(e)) {
      if (!opts.dryRun) {
        await db.update(schema.emails).set({ attempts: attempts - 1, status: "new", error: msg.slice(0, 300) }).where(eq(schema.emails.id, id));
        if (!(await getSetting("ai:down"))) await setSetting("ai:down", { since: new Date().toISOString(), reason: msg.slice(0, 200) });
        await opsAlert("ai-down", "AI is unavailable: email reading has stopped", `${msg.slice(0, 300)}\n\nNothing is lost: every email waits in the queue and is read as soon as the AI works again.`, true);
      }
      throw new AiServiceError(msg);
    }
    const final = !opts.dryRun && attempts >= MAX_ATTEMPTS;
    if (!opts.dryRun) await db.update(schema.emails).set({ status: final ? "failed" : "retry", error: msg.slice(0, 500) }).where(eq(schema.emails.id, id));
    return { ok: false, error: msg, gaveUp: final ? `${subject.slice(0, 80)} (from ${from.slice(0, 60)}): ${msg.slice(0, 120)}\n  ${google.gmailLink(id)}` : undefined };
  }
}

export async function saveItems(conn: Connection, emailId: string, sentAt: Date, items: FoundItem[]) {
  const db = await getDb();
  for (const it of items) {
    const startAt = toInstant(it.start, it.timezone);
    const endAt = it.end ? toInstant(it.end, it.allDay ? it.timezone : it.endTimezone ?? it.timezone) : null;
    await db
      .insert(schema.scheduleItems)
      .values({
        id: randomUUID(),
        emailId,
        connectionId: conn.id,
        title: it.title,
        kind: it.kind,
        startAt,
        endAt,
        allDay: it.allDay,
        timezone: it.timezone,
        endTimezone: it.endTimezone,
        location: it.location,
        sourceName: it.sourceName,
        sourceQuote: it.sourceQuote,
        dateQuote: it.dateQuote,
        sourceLink: google.gmailLink(emailId),
        confidence: it.confidence,
        fingerprint: fingerprint(it),
        family: it.family,
        status: "new",
      })
      .onConflictDoNothing();
  }
  await supersedeOlderVersions(emailId, sentAt, items);
}

// > 0 when version/date a is newer than b. Version numbers win when both documents have one and they differ.
export function compareVersions(va: number | null, ta: Date, vb: number | null, tb: Date): number {
  if (va != null && vb != null && va !== vb) return Math.sign(va - vb);
  return Math.sign(ta.getTime() - tb.getTime());
}

export function versionOf(name: string): number | null {
  const m = name.toLowerCase().match(/\b(?:v|ver|version|rev|revision|issue)\s*\.?\s*(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

// A newer version of the same document replaces the old one's dates in the calendar.
// Dates that are identical in both versions are left alone.
export async function supersedeOlderVersions(emailId: string, sentAt: Date, items: FoundItem[]) {
  const db = await getDb();
  const families = new Map<string, { fps: Set<string>; version: number | null }>();
  for (const it of items) {
    if (!it.family) continue;
    const f = families.get(it.family) ?? { fps: new Set(), version: versionOf(it.sourceName) };
    f.fps.add(fingerprint(it));
    families.set(it.family, f);
  }
  for (const [family, f] of families) {
    const others = await db
      .select({ id: schema.scheduleItems.id, fp: schema.scheduleItems.fingerprint, status: schema.scheduleItems.status, sourceName: schema.scheduleItems.sourceName, emailId: schema.scheduleItems.emailId, receivedAt: schema.emails.receivedAt })
      .from(schema.scheduleItems)
      .innerJoin(schema.emails, eq(schema.emails.id, schema.scheduleItems.emailId))
      .where(and(eq(schema.scheduleItems.family, family), ne(schema.scheduleItems.emailId, emailId), inArray(schema.scheduleItems.status, ["new", "added", "duplicate"])));
    const newerFps = new Set<string>();
    let newerExists = false;
    for (const o of others) {
      const c = compareVersions(f.version, sentAt, versionOf(o.sourceName), o.receivedAt);
      if (c < 0) { newerExists = true; newerFps.add(o.fp); continue; }
      if (c === 0 || f.fps.has(o.fp)) continue;
      // This email is the newer version: the old version's changed dates come out.
      await db
        .update(schema.scheduleItems)
        .set({ status: o.status === "added" ? "to_remove" : "superseded", lastError: `replaced by a newer version (${emailId})` })
        .where(eq(schema.scheduleItems.id, o.id));
    }
    // This email is an OLDER version read after the newer one (a retry, or a backlog read newest first):
    // its dates that the newer version changed must not go in.
    if (newerExists) {
      const stale = [...f.fps].filter((fp) => !newerFps.has(fp));
      if (stale.length)
        await db
          .update(schema.scheduleItems)
          .set({ status: "superseded", lastError: "an already-read newer version replaces it" })
          .where(and(eq(schema.scheduleItems.emailId, emailId), inArray(schema.scheduleItems.fingerprint, stale), eq(schema.scheduleItems.status, "new")));
    }
  }
}

async function saveInvoices(emailId: string, receivedAt: Date, invoices: FoundInvoice[]) {
  const db = await getDb();
  for (const inv of invoices) {
    await db
      .insert(schema.invoices)
      .values({
        id: randomUUID(),
        source: "email",
        emailId,
        vendor: inv.vendor,
        amount: inv.amount,
        currency: inv.currency,
        usdApprox: toUsd(inv.amount, inv.currency),
        invoiceNumber: inv.invoiceNumber,
        issueDate: inv.issueDate,
        dueDate: inv.dueDate,
        billTo: inv.billTo,
        kind: inv.kind,
        finalNotice: inv.finalNotice,
        verified: inv.verified,
        quote: inv.amountQuote,
        sourceName: inv.sourceName,
        sourceLink: google.gmailLink(emailId),
        confidence: inv.confidence,
        fingerprint: invoiceFingerprint(inv),
        receivedAt,
        lastSeenAt: receivedAt,
      })
      // Seen before (a reminder, a final notice, the invoice after its quote): keep one bill, but let it
      // get MORE urgent, so the escalation is alerted.
      .onConflictDoUpdate({
        target: schema.invoices.fingerprint,
        set: {
          finalNotice: sql`${schema.invoices.finalNotice} or excluded.final_notice`,
          kind: sql`case when ${schema.invoices.kind} = 'quote' and excluded.kind <> 'quote' then excluded.kind else ${schema.invoices.kind} end`,
          dueDate: sql`case when ${schema.invoices.dueDate} is null then excluded.due_date when excluded.due_date is null then ${schema.invoices.dueDate} else least(${schema.invoices.dueDate}, excluded.due_date) end`,
          verified: sql`${schema.invoices.verified} or excluded.verified`,
          sourceLink: sql`case when excluded.last_seen_at > coalesce(${schema.invoices.lastSeenAt}, ${schema.invoices.receivedAt}) then excluded.source_link else ${schema.invoices.sourceLink} end`,
          lastSeenAt: sql`greatest(coalesce(${schema.invoices.lastSeenAt}, ${schema.invoices.receivedAt}), excluded.last_seen_at)`,
        },
      });
  }
}

function printDry(subject: string, from: string, sources: Source[], items: FoundItem[], invoices: FoundInvoice[], dropped: { title: string; reason: string }[], notes: string[]) {
  console.log(`\n# ${subject}  (${from})`);
  console.log(`  sources: ${sources.map((s) => `${s.name}${s.transcribed ? " [read visually]" : ""} ${s.text.length}ch`).join(", ")}`);
  for (const it of items) console.log(`  + [${it.kind}] ${it.title} | ${it.start}${it.end ? " -> " + it.end : ""} ${it.timezone}${it.endTimezone ? "->" + it.endTimezone : ""} | ${it.confidence}% | "${it.sourceQuote.slice(0, 90)}"${it.dateQuote ? ` @ "${it.dateQuote.slice(0, 40)}"` : ""}`);
  for (const i of invoices) console.log(`  $ [${i.kind}] ${i.vendor} ${i.currency ?? "?"} ${i.amount ?? "?"} due ${i.dueDate ?? "-"} to ${i.billTo ?? "-"} ${i.verified ? "VERIFIED" : "UNVERIFIED"} | "${(i.amountQuote ?? "").slice(0, 60)}"`);
  for (const d of dropped) console.log(`  - dropped: ${d.title} (${d.reason})`);
  for (const n of notes) console.log(`  ! ${n}`);
  if (!items.length && !invoices.length) console.log(`  (nothing found)`);
}

export { env as _env };
