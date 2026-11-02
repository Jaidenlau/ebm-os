import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { createHash } from "node:crypto";
import { env } from "./env";
import { quoteFound, checkEvidence, amountInText, familyKey, norm, normalizeCurrency, timesInText } from "./verify";
import { recordUsage } from "./ai-usage";
import { routeIn } from "./airports";

export { quoteFound } from "./verify";

// Reads one email (body + attachments as text) and reports:
//   items:    dated commitments for the calendar
//   invoices: anything asking for money (or confirming a payment)
// Every claim must come with a word-for-word quote that we then CHECK against the document.
// Items whose date or time is not backed by the quote are dropped. Invoices are never dropped:
// if the amount can't be verified they are kept and marked unverified, so a bill can't vanish.

export const ItemSchema = z.object({
  title: z.string().min(3).max(140),
  kind: z.enum(["session", "travel", "deadline", "meeting", "other"]),
  start: z.string().describe("Local wall-clock time 'YYYY-MM-DDTHH:MM', or 'YYYY-MM-DD' when no time is written"),
  end: z.string().nullable(),
  allDay: z.boolean(),
  timezone: z.string().describe("IANA zone the start time is written in, e.g. Europe/Rome"),
  endTimezone: z.string().nullable().describe("Flights only: IANA zone of the arrival city"),
  location: z.string().nullable(),
  sourceName: z.string().describe("'email body' or the attachment file name"),
  sourceQuote: z.string().min(4).max(400).describe("Word-for-word line stating the item, including its time if one is written"),
  dateQuote: z.string().nullable().describe("Word-for-word text stating the date (e.g. the timetable day heading)"),
  confidence: z.number().int().min(0).max(100),
});
export type Item = z.infer<typeof ItemSchema>;

export const InvoiceSchema = z.object({
  vendor: z.string().min(1).max(160),
  amount: z.number().nullable(),
  currency: z.string().nullable(),
  amountQuote: z.string().nullable().describe("Word-for-word text showing the amount"),
  invoiceNumber: z.string().nullable(),
  issueDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  billTo: z.string().nullable(),
  kind: z.enum(["invoice", "bill", "payment_request", "reminder", "statement", "receipt", "quote"]),
  finalNotice: z.boolean(),
  sourceName: z.string(),
  confidence: z.number().int().min(0).max(100),
});
export type Invoice = z.infer<typeof InvoiceSchema>;

const OutputSchema = z.object({ items: z.array(ItemSchema), invoices: z.array(InvoiceSchema), summary: z.string() });
const InvoiceOnlySchema = z.object({ invoices: z.array(InvoiceSchema) });

export type Source = { name: string; text: string; transcribed?: boolean };

export type FoundItem = Omit<Item, "dateQuote"> & { dateQuote: string | null; family: string | null };
export type FoundInvoice = Invoice & { verified: boolean };

export const MIN_CONFIDENCE = 60;
const SOURCE_CAP = 60_000;
const TOTAL_CAP = 180_000;

const SYSTEM = () => `You read one email, with its attachments, received by ${env.principal}, a racing driver who runs Earl Bamber Motorsport (EBM) and related companies. Report two things.

1. DATED COMMITMENTS (items): race sessions and track activity, travel (flights, hotels, transfers, hire cars), deadlines (entries, homologation, payments, documents), meetings, and other fixed-time events.
- Only what is explicitly written. Never guess a date or a time.
- Travel and personal bookings count only if they are for ${env.principal}. Shared items (session timetables, track schedules, deadlines, meetings, team events) always count.
- sourceQuote: copy, character for character, the line that states the item, INCLUDING its time if a time is written. It is checked by machine.
- dateQuote: copy, character for character, the text that states the item's date (for timetables, the day heading such as "Friday 6 November"). Checked by machine. If the date is inside sourceQuote, repeat that text.
- start/end: local wall-clock "YYYY-MM-DDTHH:MM", or "YYYY-MM-DD" with allDay true when no time is written. Missing year: the next occurrence after the email date.
- timezone: IANA zone for the place the times are written for (circuit or city), e.g. Monza Europe/Rome, Sepang Asia/Kuala_Lumpur, Bathurst Australia/Sydney, Daytona America/New_York. Flights: start in the departure city's zone, end at arrival local time, endTimezone the arrival city's zone.
- One item per timetable row, per flight, per hotel stay (check-in date to check-out date as one all-day item).
- Skip meals (breakfast, lunch, coffee) and "drivers arrive" rows. Keep named functions such as dinners with sponsors.
- Ignore newsletters, marketing, webinars and promotions unless they contain a booking ${env.principal} has made.
- Titles short and specific: "FP1 - Monza", "Flight LHR-LIN BA570", "Hotel de la Ville Monza".
- confidence 90+ only when date, time and meaning are unambiguous.

2. MONEY (invoices): every invoice, bill, payment request, payment reminder, statement with an amount due, final notice, quote, or receipt for a payment already made.
- vendor: who is asking to be paid (the issuer), as written.
- amount: the TOTAL payable including tax (for a statement, the amount due now). Never a subtotal. Null if no amount is written.
- currency: ISO 4217 code. "$" alone: use the issuer's country if obvious, else USD.
- amountQuote: copy, character for character, the text that shows that amount. Checked by machine.
- invoiceNumber, issueDate and dueDate (YYYY-MM-DD) when written. "Due on receipt" means dueDate = issueDate.
- billTo: the company or person it is addressed to, as written.
- kind: invoice | bill | payment_request | reminder | statement | receipt | quote.
- finalNotice: true if it says final notice, overdue, past due, legal action, suspension or collections.
- One entry per distinct invoice; the same invoice attached twice is one entry.

Call the report tool once. Use empty lists when there is nothing.`;

function client() {
  return new Anthropic({ apiKey: env.anthropicApiKey, maxRetries: 4 });
}

function corpus(sources: Source[]): { text: string; truncated: boolean } {
  let total = 0;
  let truncated = false;
  const parts: string[] = [];
  for (const s of sources) {
    let t = s.text;
    if (t.length > SOURCE_CAP) { t = t.slice(0, SOURCE_CAP); truncated = true; }
    if (total + t.length > TOTAL_CAP) { t = t.slice(0, Math.max(0, TOTAL_CAP - total)); truncated = true; }
    total += t.length;
    parts.push(`===== SOURCE: ${s.name} =====\n${t}`);
  }
  return { text: parts.join("\n\n"), truncated };
}

type AiOpts = { model?: string };

export async function callTool<T extends z.ZodType>(system: string, user: string, toolName: string, schema: T, opts: AiOpts = {}): Promise<z.infer<T>> {
  const model = opts.model ?? env.aiModel;
  const res = await client()
    .messages.stream({
      model,
      max_tokens: 32000,
      system,
      tools: [{ name: toolName, description: "Report what you found.", input_schema: z.toJSONSchema(schema) as Anthropic.Tool["input_schema"] }],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: user }],
    })
    .finalMessage();
  recordUsage(model, res.usage);
  const call = res.content.find((c) => c.type === "tool_use");
  if (!call || call.type !== "tool_use") {
    const prose = res.content.map((c) => (c.type === "text" ? c.text : "")).join("").slice(0, 200);
    throw new Error(`AI did not call ${toolName} (stop: ${res.stop_reason}) ${prose}`);
  }
  const parsed = schema.safeParse(call.input);
  if (!parsed.success) throw new Error(`AI output did not match schema: ${parsed.error.message.slice(0, 300)}`);
  return parsed.data;
}

function findSource(sources: Source[], preferred: string, quote: string | null): Source | null {
  if (!quote) return sources.find((s) => s.name === preferred) ?? null;
  const first = sources.find((s) => s.name === preferred);
  if (first && quoteFound(first.text, quote)) return first;
  return sources.find((s) => quoteFound(s.text, quote)) ?? null;
}

export function verifyItem(it: Item, sources: Source[], sentAt: Date, now = new Date()): { item?: FoundItem; dropped?: string } {
  const src = findSource(sources, it.sourceName, it.sourceQuote);
  if (!src) return { dropped: "quote not found in any source" };
  let start = cleanLocal(it.start);
  let end = it.end ? cleanLocal(it.end) : null;
  if (!validLocal(start)) return { dropped: `bad start ${it.start}` };
  if (end && !validLocal(end)) end = null;
  let confidence = it.confidence;
  let timezone = it.timezone;
  let title = it.title;
  let endTimezone = it.endTimezone && validZone(it.endTimezone) ? it.endTimezone : null;
  // Flights: the airports decide the clocks, not the AI. Times are written in each airport's local time.
  if (it.kind === "travel") {
    const route = routeIn(`${it.title} ${it.sourceQuote}`);
    if (route) {
      timezone = route.fromZone;
      if (route.toZone) endTimezone = route.toZone;
    }
  }
  if (!validZone(timezone)) {
    // We don't know which clock the time is on: keep the day (that is certain), show the written time in
    // the title, and mark it (check), rather than putting it in hours off.
    timezone = env.timezone;
    confidence = Math.min(confidence, 79);
    if (start.includes("T")) title = `${title} (${start.slice(11, 16)} local time)`;
    start = start.slice(0, 10);
    end = end ? end.slice(0, 10) : null;
  }

  const dateQuoteFound = !!it.dateQuote && sources.some((s) => quoteFound(s.text, it.dateQuote!));
  const ev = checkEvidence({ start, end, allDay: it.allDay || !start.includes("T"), quote: it.sourceQuote, dateQuote: it.dateQuote, dateQuoteFound });
  if (!ev.ok) return { dropped: ev.reason };
  let allDay = it.allDay || !start.includes("T");
  if (ev.forceAllDay) {
    allDay = true;
    const sd = start.slice(0, 10);
    const ed = end ? end.slice(0, 10) : null;
    start = sd;
    end = ed && ed !== sd ? ed : null;
  }
  if (ev.dropEnd) end = null;
  if (allDay) { start = start.slice(0, 10); end = end ? end.slice(0, 10) : null; }
  if (ev.capConfidence) confidence = Math.min(confidence, ev.capConfidence);
  if (src.transcribed) confidence = Math.min(confidence, 85);

  const startAt = toInstant(start, timezone);
  const endAt = end ? toInstant(end, allDay ? timezone : endTimezone ?? timezone) : null;
  if (startAt.getTime() < sentAt.getTime() - 2 * 86_400_000 || startAt.getTime() > sentAt.getTime() + 450 * 86_400_000) return { dropped: `date ${start} implausible for an email sent ${sentAt.toISOString().slice(0, 10)}` };
  if ((endAt ?? startAt).getTime() < now.getTime() - 86_400_000) return { dropped: "already past" };
  if (confidence < MIN_CONFIDENCE) return { dropped: `low confidence ${confidence}` };

  return { item: { ...it, title, start, end, allDay, timezone, endTimezone, confidence, sourceName: src.name, dateQuote: dateQuoteFound ? it.dateQuote : null, family: familyKey(src.name) } };
}

export function verifyInvoice(inv: Invoice, sources: Source[]): FoundInvoice {
  const src = findSource(sources, inv.sourceName, inv.amountQuote);
  const quoteOk = !!inv.amountQuote && !!src;
  const amountOk = inv.amount != null && !!inv.amountQuote && amountInText(inv.amount, inv.amountQuote);
  const currency = normalizeCurrency(inv.currency);
  const date = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d.trim()) && !Number.isNaN(Date.parse(d)) ? d.trim() : null);
  return {
    ...inv,
    currency,
    issueDate: date(inv.issueDate),
    dueDate: date(inv.dueDate),
    sourceName: src?.name ?? inv.sourceName,
    verified: quoteOk && amountOk && !!currency,
    confidence: quoteOk && amountOk ? inv.confidence : Math.min(inv.confidence, 50),
  };
}

export async function extractEmail(input: { subject: string; from: string; sentAt: Date; sources: Source[] }, opts: AiOpts = {}) {
  const { text, truncated } = corpus(input.sources);
  const user = `Email subject: ${input.subject}\nFrom: ${input.from}\nSent: ${input.sentAt.toISOString()}\n\n${text}`;
  // Schedule-heavy emails (8+ clock times: timetables, itineraries) get the stronger model.
  const model = opts.model ?? (timesInText(text).length >= 8 ? env.aiModelDense : env.aiModel);
  const out = await callTool(SYSTEM(), user, "report", OutputSchema, { model });
  const items: FoundItem[] = [];
  const dropped: { title: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const it of out.items) {
    const r = verifyItem(it, input.sources, input.sentAt);
    if (r.item) {
      const fp = fingerprint(r.item);
      if (seen.has(fp)) continue;
      // One line of text, one start time: one event, even if the AI described it three ways.
      const same = `${r.item.kind}|${r.item.start}|${norm(r.item.sourceQuote)}`;
      if (seen.has(same)) { dropped.push({ title: it.title, reason: "same line and time as another item" }); continue; }
      seen.add(fp);
      seen.add(same);
      items.push(r.item);
    } else dropped.push({ title: it.title, reason: r.dropped ?? "unknown" });
  }
  const invoices = dedupeInvoices(out.invoices.map((i) => verifyInvoice(i, input.sources)));
  return { items, invoices, dropped, summary: out.summary, truncated };
}

// Second net: a focused pass used when the email looks like a bill but the first pass found none.
export async function extractInvoicesOnly(input: { subject: string; from: string; sentAt: Date; sources: Source[] }, opts: AiOpts = {}) {
  const { text } = corpus(input.sources);
  const system = `You check emails received by ${env.principal} for anything asking for money: invoices, bills, payment requests, reminders, statements with an amount due, final notices, quotes, and receipts. Follow these rules: vendor is the issuer; amount is the total payable including tax (null if none written); currency ISO 4217; amountQuote copied character for character; dates YYYY-MM-DD; billTo as written; one entry per distinct invoice. Report an empty list if there is truly nothing about money owed or paid.`;
  const out = await callTool(system, `Email subject: ${input.subject}\nFrom: ${input.from}\nSent: ${input.sentAt.toISOString()}\n\n${text}`, "report_money", InvoiceOnlySchema, opts);
  return dedupeInvoices(out.invoices.map((i) => verifyInvoice(i, input.sources)));
}

// Within ONE email, the same vendor and amount is the same bill, whatever number the AI read off each
// attached copy (the same PDF is often attached twice). Different amounts stay separate bills.
function dedupeInvoices(list: FoundInvoice[]): FoundInvoice[] {
  const out: FoundInvoice[] = [];
  for (const i of list) {
    const k = `${norm(i.vendor).replace(/[^a-z0-9]/g, "").slice(0, 24)}|${i.amount ?? "?"}|${i.currency ?? "?"}|${i.kind === "receipt" ? "r" : ""}`;
    const prev = out.find((o) => `${norm(o.vendor).replace(/[^a-z0-9]/g, "").slice(0, 24)}|${o.amount ?? "?"}|${o.currency ?? "?"}|${o.kind === "receipt" ? "r" : ""}` === k);
    if (!prev) out.push(i);
    else if (!prev.invoiceNumber && i.invoiceNumber) prev.invoiceNumber = i.invoiceNumber;
  }
  return out;
}

export function invoiceFingerprint(i: { vendor: string; amount: number | null; currency: string | null; invoiceNumber: string | null; kind?: string }): string {
  const v = norm(i.vendor).replace(/[^a-z0-9]/g, "").slice(0, 24);
  const n = (i.invoiceNumber ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return createHash("sha1").update(`${v}|${i.amount ?? "?"}|${i.currency ?? "?"}|${n}|${i.kind === "receipt" ? "r" : ""}`).digest("hex").slice(0, 24);
}

// Same event from two emails collapses to one item.
export function fingerprint(it: { title: string; start: string; kind: string }): string {
  const t = norm(it.title).replace(/[^a-z0-9]+/g, " ").trim();
  return createHash("sha1").update(`${it.kind}|${t}|${it.start.slice(0, 16)}`).digest("hex").slice(0, 20);
}

// "2026-11-05T09:00:00+01:00" or "...Z" -> "2026-11-05T09:00" (zone handled separately)
export function cleanLocal(s: string): string {
  let t = s.trim().replace(/(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/i, "");
  t = t.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}$/, "$1");
  return t;
}
export function validLocal(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s)) return false;
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
export function validZone(z: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
}

// Convert a local wall-clock string + zone into a real instant.
export function toInstant(local: string, zone: string): Date {
  local = cleanLocal(local);
  if (/^\d{4}-\d{2}-\d{2}$/.test(local)) local += "T00:00";
  if (!validLocal(local)) throw new Error(`bad local time ${local}`);
  const wall = Date.parse(local + "Z"); // the wall-clock time, read as if it were UTC
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
  };
  // Two passes: the offset must be the one in force AT the result, not at the first guess, or times
  // near a daylight-saving change land an hour (or a day, for all-day items) off.
  const first = wall - offsetAt(wall);
  return new Date(wall - offsetAt(first));
}
