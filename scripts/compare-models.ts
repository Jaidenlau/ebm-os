// Runs two AI models on the same real emails and compares what each one finds.
// Reads mail only: writes nothing to the database, adds nothing to any calendar, sends nothing.
// Scanned PDFs and photos are transcribed once (TRANSCRIBE_MODEL) and shared by both runs.
//   npx tsx scripts/compare-models.ts --bills 20 --random 20 --q "subject:Monza from:rodger"
import "dotenv/config";
import { createHash } from "node:crypto";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { readAttachment } from "@/lib/docs";
import { extractEmail, extractInvoicesOnly, type Source, type FoundItem, type FoundInvoice } from "@/lib/extract";
import { invoiceSignals, scannedMailboxes } from "@/jobs/ingest";
import { similarity } from "@/lib/verify";
import { usage, costUsd } from "@/lib/ai-usage";

function arg(name: string, dflt?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const A = arg("a", "claude-sonnet-5-5")!;
const B = arg("b", "claude-haiku-5-5")!;
const BILLS = Number(arg("bills", "20"));
const RANDOM = Number(arg("random", "20"));
const EXTRA_Q = arg("q");

const BILL_QUERY =
  'newer_than:30d (invoice OR inv OR bill OR statement OR remittance OR "payment due" OR "amount due" OR overdue OR "final notice" OR proforma OR factura OR fattura OR facture OR rechnung OR receipt OR quotation OR quote)';
const pick = (ids: string[], n: number, seen: Set<string>) =>
  ids
    .filter((id) => !seen.has(id))
    .sort((x, y) => createHash("md5").update(x).digest("hex").localeCompare(createHash("md5").update(y).digest("hex")))
    .slice(0, n);

type Run = { items: FoundItem[]; invoices: FoundInvoice[]; dropped: number };

async function run(model: string, e: { subject: string; from: string; sentAt: Date; sources: Source[]; signal: boolean }): Promise<Run> {
  const ex = await extractEmail(e, { model });
  let invoices = ex.invoices;
  if (!invoices.length && e.signal) invoices = await extractInvoicesOnly(e, { model });
  return { items: ex.items, invoices, dropped: ex.dropped.length };
}

const day = (s: string) => s.slice(0, 10);
const itemKey = (i: FoundItem) => `${i.start}${i.end ? "→" + i.end : ""} ${i.allDay ? "all-day" : i.timezone}${i.endTimezone ? "→" + i.endTimezone : ""}`;

function matchItems(a: FoundItem[], b: FoundItem[]) {
  const used = new Set<number>();
  const pairs: [FoundItem, FoundItem][] = [];
  const onlyA: FoundItem[] = [];
  for (const x of a) {
    let best = -1;
    let bestScore = 0;
    b.forEach((y, j) => {
      if (used.has(j) || day(x.start) !== day(y.start)) return;
      const score = similarity(x.title, y.title) + (x.start === y.start ? 0.5 : 0) + (x.kind === y.kind ? 0.2 : 0);
      if (score > bestScore) { bestScore = score; best = j; }
    });
    if (best >= 0 && bestScore >= 0.5) { used.add(best); pairs.push([x, b[best]]); } else onlyA.push(x);
  }
  return { pairs, onlyA, onlyB: b.filter((_, j) => !used.has(j)) };
}

const owed = (i: FoundInvoice) => i.kind !== "receipt" && i.kind !== "quote";
function matchInvoices(a: FoundInvoice[], b: FoundInvoice[]) {
  const used = new Set<number>();
  const pairs: [FoundInvoice, FoundInvoice][] = [];
  const onlyA: FoundInvoice[] = [];
  for (const x of a) {
    const j = b.findIndex((y, k) => !used.has(k) && ((x.amount != null && y.amount != null && Math.abs(x.amount - y.amount) < 0.01 && x.currency === y.currency) || (!!x.invoiceNumber && x.invoiceNumber === y.invoiceNumber)));
    if (j >= 0) { used.add(j); pairs.push([x, b[j]]); } else onlyA.push(x);
  }
  return { pairs, onlyA, onlyB: b.filter((_, k) => !used.has(k)) };
}

const money = (i: FoundInvoice) => `${i.vendor} ${i.currency ?? "?"} ${i.amount ?? "?"} due ${i.dueDate ?? "-"} ${i.kind}${i.finalNotice ? " FINAL" : ""}${i.verified ? "" : " (unverified)"}`;

async function main() {
  const conn = scannedMailboxes(await listConnections("google"))[0];
  if (!conn) throw new Error("no scanned mailbox");
  const seen = new Set<string>();
  const chosen: { id: string; why: string }[] = [];
  if (EXTRA_Q) for (const id of await google.listMessageIds(conn.id, `${EXTRA_Q} -in:sent -in:drafts -in:chats`, 10)) { seen.add(id); chosen.push({ id, why: "named" }); }
  for (const id of pick(await google.listMessageIds(conn.id, `${BILL_QUERY} -in:sent -in:drafts -in:chats`, 500), BILLS, seen)) { seen.add(id); chosen.push({ id, why: "bill?" }); }
  for (const id of pick(await google.listMessageIds(conn.id, "newer_than:7d -in:sent -in:drafts -in:chats", 1000), RANDOM, seen)) { seen.add(id); chosen.push({ id, why: "random" }); }
  console.log(`Comparing ${A} (A) with ${B} (B) on ${chosen.length} emails from ${conn.label}\n`);

  const tot = { emails: 0, aItems: 0, bItems: 0, matched: 0, bMissed: 0, bExtra: 0, timeDiff: 0, aBills: 0, bBills: 0, billMatched: 0, bMissedBills: 0, bExtraBills: 0, billDiff: 0, aDropped: 0, bDropped: 0 };
  for (const { id, why } of chosen) {
    const m = await google.getMessage(conn.id, id);
    const { text, attachments } = google.flatten(m);
    const subject = google.header(m, "subject") || "(no subject)";
    const from = google.header(m, "from");
    const sentAt = new Date(Number(m.internalDate));
    const sources: Source[] = [{ name: "email body", text }];
    for (const a of attachments) {
      const r = await readAttachment(await google.getAttachment(conn.id, id, a.id), a.name, a.mime);
      sources.push(...r.docs.map((d) => ({ name: d.name, text: d.text, transcribed: d.transcribed })));
    }
    const e = { subject, from, sentAt, sources, signal: invoiceSignals(subject, text, attachments.map((a) => a.name)) };
    const [ra, rb] = await Promise.all([run(A, e), run(B, e)]);
    tot.emails++;
    tot.aItems += ra.items.length; tot.bItems += rb.items.length; tot.aDropped += ra.dropped; tot.bDropped += rb.dropped;
    const mi = matchItems(ra.items, rb.items);
    const diffs = mi.pairs.filter(([x, y]) => itemKey(x) !== itemKey(y));
    tot.matched += mi.pairs.length; tot.bMissed += mi.onlyA.length; tot.bExtra += mi.onlyB.length; tot.timeDiff += diffs.length;
    const ia = ra.invoices.filter(owed), ib = rb.invoices.filter(owed);
    const mv = matchInvoices(ia, ib);
    const vdiffs = mv.pairs.filter(([x, y]) => x.dueDate !== y.dueDate || x.finalNotice !== y.finalNotice || x.verified !== y.verified);
    tot.aBills += ia.length; tot.bBills += ib.length; tot.billMatched += mv.pairs.length; tot.bMissedBills += mv.onlyA.length; tot.bExtraBills += mv.onlyB.length; tot.billDiff += vdiffs.length;

    const same = !mi.onlyA.length && !mi.onlyB.length && !diffs.length && !mv.onlyA.length && !mv.onlyB.length && !vdiffs.length;
    console.log(`${same ? "SAME" : "DIFF"} [${why}] ${subject.slice(0, 70)} | A ${ra.items.length} dates ${ia.length} bills | B ${rb.items.length} dates ${ib.length} bills`);
    for (const x of mi.onlyA) console.log(`   B missed date: ${x.title} | ${itemKey(x)} | "${x.sourceQuote.slice(0, 90)}"`);
    for (const y of mi.onlyB) console.log(`   B extra date:  ${y.title} | ${itemKey(y)} | "${y.sourceQuote.slice(0, 90)}"`);
    for (const [x, y] of diffs) console.log(`   time differs:  ${x.title} | A ${itemKey(x)} | B ${itemKey(y)}`);
    for (const x of mv.onlyA) console.log(`   B missed bill: ${money(x)}`);
    for (const y of mv.onlyB) console.log(`   B extra bill:  ${money(y)}`);
    for (const [x, y] of vdiffs) console.log(`   bill differs:  A ${money(x)} | B ${money(y)}`);
  }
  console.log("\nTotals", JSON.stringify(tot));
  for (const [model, u] of Object.entries(usage)) {
    const c = costUsd(model, u);
    console.log(`${model}: ${u.calls} calls, ${u.input} in / ${u.output} out tokens${c != null ? `, $${c.toFixed(3)}` : ""}`);
  }
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
