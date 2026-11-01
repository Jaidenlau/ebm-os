import { eq, and, inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { pdfText } from "@/lib/pdf";
import { looksGarbled, transcribePdf } from "@/lib/transcribe";
import { extractItems, fingerprint, toInstant, type Source } from "@/lib/extract";
import { log } from "@/lib/activity";

// Looks at recent mail in every connected Google mailbox, pulls schedule items
// out of the body and PDF attachments, and stores them as pending for Earl to confirm.

export type ScanOptions = {
  query?: string; // Gmail search, defaults to the last 14 days
  max?: number;
  dryRun?: boolean; // do everything except writing items
  onlyMessageId?: string;
};

export async function scanInbox(opts: ScanOptions = {}) {
  const db = await getDb();
  const report: { email: string; subject: string; items: number; dropped: number; skipped?: string }[] = [];

  for (const conn of await listConnections("google")) {
    if (!isScannedMailbox(conn.label)) continue; // e.g. the brief sender account is never read
    const ids = opts.onlyMessageId
      ? [opts.onlyMessageId]
      : await google.listMessageIds(conn.id, opts.query ?? "newer_than:14d -category:promotions -category:social", opts.max ?? 40);

    for (const id of ids) {
      const [seen] = await db.select().from(schema.emails).where(eq(schema.emails.id, id));
      if (seen && seen.status === "scanned" && !opts.onlyMessageId) continue;

      const m = await google.getMessage(conn.id, id);
      const subject = google.header(m, "subject") || "(no subject)";
      const from = google.header(m, "from");
      const sentAt = new Date(Number(m.internalDate));
      const { text, attachments } = google.flatten(m);

      if (!opts.dryRun) {
        await db
          .insert(schema.emails)
          .values({ id, connectionId: conn.id, threadId: m.threadId, from, subject, receivedAt: sentAt, snippet: m.snippet, attachments, status: "new" })
          .onConflictDoNothing();
      }

      // Cheap pre-filter: only spend AI on mail that could hold a date.
      if (!looksSchedulable(subject, text, attachments)) {
        if (!opts.dryRun) await db.update(schema.emails).set({ status: "skipped", scannedAt: new Date() }).where(eq(schema.emails.id, id));
        report.push({ email: conn.label, subject, items: 0, dropped: 0, skipped: "no dates" });
        continue;
      }

      const sources: Source[] = [{ name: "email body", text }];
      for (const a of attachments) {
        if (a.mime !== "application/pdf" && !a.name.toLowerCase().endsWith(".pdf")) continue;
        if (a.size > 15_000_000) continue;
        try {
          const buf = await google.getAttachment(conn.id, id, a.id);
          const { text: t } = await pdfText(buf);
          if (looksGarbled(t)) {
            const read = await transcribePdf(buf, a.name);
            sources.push({ name: a.name, text: read.length > 20 ? read : `(PDF could not be read: ${a.name})` });
          } else {
            sources.push({ name: a.name, text: t });
          }
        } catch (e) {
          sources.push({ name: a.name, text: `(could not read PDF: ${(e as Error).message})` });
        }
      }

      try {
        const { items, dropped } = await extractItems({ subject, from, sentAt, sources });
        let stored = 0;
        for (const it of items) {
          const fp = fingerprint(it);
          const startAt = toInstant(it.start, it.timezone);
          const endAt = it.end ? toInstant(it.end, it.timezone) : null;
          if (opts.dryRun) { stored++; continue; }
          const res = await db
            .insert(schema.scheduleItems)
            .values({
              id: randomUUID(),
              emailId: id,
              connectionId: conn.id,
              title: it.title,
              kind: it.kind,
              startAt,
              endAt,
              allDay: it.allDay,
              timezone: it.timezone,
              location: it.location,
              notes: it.notes,
              sourceName: it.sourceName,
              sourceQuote: it.sourceQuote,
              sourceLink: google.gmailLink(id),
              confidence: it.confidence,
              fingerprint: fp,
            })
            .onConflictDoNothing()
            .returning({ id: schema.scheduleItems.id });
          if (res.length) stored++;
        }
        if (!opts.dryRun) {
          await db.update(schema.emails).set({ status: "scanned", scannedAt: new Date() }).where(eq(schema.emails.id, id));
          await log("system", "scan.email", { emailId: id, subject, items: stored, dropped: dropped.length });
        }
        report.push({ email: conn.label, subject, items: stored, dropped: dropped.length });
        if (opts.dryRun) {
          console.log(`\n# ${subject}  (${from})`);
          console.log(`  sources: ${sources.map((s) => `${s.name} ${s.text.length} chars`).join(", ")}`);
          for (const it of items) console.log(`  + [${it.kind}] ${it.title} | ${it.start}${it.end ? " -> " + it.end : ""} ${it.timezone} | ${it.confidence}%\n      from ${it.sourceName}: "${it.sourceQuote.slice(0, 120)}"`);
          for (const d of dropped) console.log(`  - dropped: ${d.title} (${d.reason})`);
        }
      } catch (e) {
        const msg = (e as Error).message;
        if (!opts.dryRun) await db.update(schema.emails).set({ status: "error", error: msg.slice(0, 500) }).where(eq(schema.emails.id, id));
        report.push({ email: conn.label, subject, items: 0, dropped: 0, skipped: `error: ${msg.slice(0, 80)}` });
      }
    }
  }
  return report;
}

// Only the principal's mailboxes are read. SCAN_MAILBOXES is a comma list of addresses; default is any non-autoploy address.
export function isScannedMailbox(address: string): boolean {
  const list = (process.env.SCAN_MAILBOXES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list.length) return list.includes(address.toLowerCase());
  return !address.toLowerCase().endsWith("@autoploy.us");
}

const DATE_HINT = /\b(\d{1,2}[:.]\d{2}|\d{1,2}\s*(am|pm)|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday|schedule|timetable|itinerary|deadline|flight|hotel|check-in|test day|practice|qualifying|race)\b/i;

export function looksSchedulable(subject: string, text: string, attachments: { name: string; mime: string }[]): boolean {
  if (attachments.some((a) => a.mime === "application/pdf" || a.name.toLowerCase().endsWith(".pdf"))) return true;
  return DATE_HINT.test(subject) || DATE_HINT.test(text.slice(0, 4000));
}

export async function pendingItems() {
  const db = await getDb();
  return db.select().from(schema.scheduleItems).where(eq(schema.scheduleItems.status, "pending")).orderBy(schema.scheduleItems.startAt);
}

// Pending items grouped by the email they came from, oldest email first.
export async function pendingByEmail() {
  const db = await getDb();
  const items = await pendingItems();
  const ids = [...new Set(items.map((i) => i.emailId))];
  const mails = ids.length ? await db.select().from(schema.emails).where(inArray(schema.emails.id, ids)) : [];
  const byId = new Map(mails.map((m) => [m.id, m]));
  return ids.map((id) => ({
    emailId: id,
    subject: byId.get(id)?.subject ?? "(email)",
    from: byId.get(id)?.from ?? "",
    receivedAt: byId.get(id)?.receivedAt ?? null,
    items: items.filter((i) => i.emailId === id),
  }));
}

export async function itemsByStatus(status: string) {
  const db = await getDb();
  return db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.status, status))).orderBy(schema.scheduleItems.startAt);
}
