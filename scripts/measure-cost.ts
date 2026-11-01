// Measures how much the AI would have to read from the scanned mailbox, to price the monthly bill.
// Reads mail only; sends nothing; makes no AI calls (scanned PDFs and photos are counted, not read).
//   npx tsx scripts/measure-cost.ts 7
import "dotenv/config";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { kindOf, readAttachment } from "@/lib/docs";
import { pdfText } from "@/lib/pdf";
import { looksGarbled } from "@/lib/transcribe";
import { invoiceSignals, scannedMailboxes } from "@/jobs/ingest";

const days = Number(process.argv[2] ?? 7);
const SOURCE_CAP = 60_000;
const TOTAL_CAP = 180_000;

type Row = { chars: number; signal: boolean; cats: string[]; scannedPages: number; images: number; hasFiles: boolean };

async function main() {
  const conn = scannedMailboxes(await listConnections("google"))[0];
  if (!conn) throw new Error("no scanned mailbox");
  const ids = await google.listMessageIds(conn.id, `newer_than:${days}d -in:sent -in:drafts -in:chats`, 10_000);
  console.log(`${conn.label}: ${ids.length} emails in the last ${days} days`);
  const rows: Row[] = [];
  let n = 0;
  for (const id of ids) {
    const m = await google.getMessage(conn.id, id);
    const subject = google.header(m, "subject");
    const { text, attachments } = google.flatten(m);
    const cats = ((m as { labelIds?: string[] }).labelIds ?? []).filter((l) => l.startsWith("CATEGORY_"));
    let chars = Math.min(text.length, SOURCE_CAP);
    let scannedPages = 0;
    let images = 0;
    for (const a of attachments) {
      const k = kindOf(a.name, a.mime);
      if (k === "pdf") {
        const buf = await google.getAttachment(conn.id, id, a.id);
        const { pages, text: t } = await pdfText(buf).catch(() => ({ pages: 1, text: "" }));
        if (looksGarbled(t)) {
          scannedPages += pages;
          chars += Math.min(pages * 2500, SOURCE_CAP); // the transcription comes back at roughly this size
        } else chars += Math.min(t.length, SOURCE_CAP);
      } else if (k === "image") {
        if (a.size >= 60_000 && a.size <= 4_500_000) {
          images++;
          chars += 1200;
        }
      } else if (["xlsx", "docx", "pptx", "pkpass", "text", "eml"].includes(k)) {
        const buf = await google.getAttachment(conn.id, id, a.id);
        const r = await readAttachment(buf, a.name, a.mime).catch(() => ({ docs: [], notes: [] }));
        for (const d of r.docs) chars += Math.min(d.text.length, SOURCE_CAP);
      }
    }
    chars = Math.min(chars, TOTAL_CAP);
    rows.push({ chars, signal: invoiceSignals(subject, text, attachments.map((a) => a.name)), cats, scannedPages, images, hasFiles: attachments.length > 0 });
    if (++n % 50 === 0) console.log(`  ${n}/${ids.length}`);
  }

  const sum = (f: (r: Row) => number, filter: (r: Row) => boolean = () => true) => rows.filter(filter).reduce((s, r) => s + f(r), 0);
  const perMonth = 30 / days;
  const out = {
    emails: rows.length,
    emailsPerDay: +(rows.length / days).toFixed(1),
    contentChars: sum((r) => r.chars),
    medianChars: rows.map((r) => r.chars).sort((a, b) => a - b)[Math.floor(rows.length / 2)] ?? 0,
    over20kChars: rows.filter((r) => r.chars > 20_000).length,
    invoiceSignalEmails: rows.filter((r) => r.signal).length,
    invoiceSignalChars: sum((r) => r.chars, (r) => r.signal),
    scannedPdfPages: sum((r) => r.scannedPages),
    photos: sum((r) => r.images),
    byCategory: Object.fromEntries(
      ["CATEGORY_PERSONAL", "CATEGORY_UPDATES", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "none"].map((c) => {
        const f = (r: Row) => (c === "none" ? r.cats.length === 0 : r.cats.includes(c));
        return [c, { emails: rows.filter(f).length, chars: sum((r) => r.chars, f), withSignalsOrFiles: rows.filter((r) => f(r) && (r.signal || r.hasFiles)).length }];
      }),
    ),
    perMonthFactor: +perMonth.toFixed(2),
  };
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
