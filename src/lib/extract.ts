import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { createHash } from "node:crypto";
import { env } from "./env";

// Turns an email (body + attachments as text) into schedule items.
// Every item must point at a verbatim quote from the source. We then CHECK that
// the quote really exists in the source; items whose quote is not found are dropped.
// This is what gives Earl "dead accuracy": nothing invented ever reaches him.

export const ItemSchema = z.object({
  title: z.string().min(3).max(120),
  kind: z.enum(["session", "travel", "deadline", "meeting", "other"]),
  start: z.string().describe("ISO 8601 local time, e.g. 2026-11-14T09:30 or 2026-11-14 for all-day"),
  end: z.string().nullable(),
  allDay: z.boolean(),
  timezone: z.string().describe("IANA zone the times are written in, e.g. Europe/Madrid"),
  location: z.string().nullable(),
  notes: z.string().nullable(),
  sourceName: z.string().describe("'email body' or the attachment file name"),
  sourceQuote: z.string().min(6).max(300).describe("Verbatim text copied from the source that states this item"),
  confidence: z.number().int().min(0).max(100),
});
export type Item = z.infer<typeof ItemSchema>;

const OutputSchema = z.object({ items: z.array(ItemSchema), summary: z.string() });

export type Source = { name: string; text: string };

const SYSTEM = `You read emails and attached documents for ${env.principal}, a racing driver and motorsport team principal, and pull out every dated commitment: race sessions, travel (flights, hotels, transfers), deadlines (entry, homologation, payment, document submission), meetings, and other fixed-time events.

Rules:
- Only output items that are explicitly written in the sources. Never guess a date or time.
- Personal items are for ${env.principal} only: a flight, hotel, hire car or transfer booked for another named person is NOT an item. Shared items (session timetables, track schedules, deadlines, meetings, team-wide events) always count.
- sourceQuote must be copied character-for-character from the source text (one contiguous span, up to 300 chars). It is checked by machine; if it does not match exactly the item is thrown away.
- Dates: resolve relative dates from the email's sent date. If a year is missing, use the nearest future year.
- Times: keep them in the timezone the document uses; set timezone to the IANA zone for the circuit or city (e.g. Barcelona -> Europe/Madrid, Suzuka -> Asia/Tokyo, Sepang -> Asia/Kuala_Lumpur, Bathurst -> Australia/Sydney). If the document has no times, make it allDay.
- Skip routine meals (breakfast, lunch, coffee) and "drivers arrive" rows. Keep named functions (e.g. a sponsor dinner, an end-of-season dinner).
- A session timetable row (e.g. "FP1 09:00-10:30") is one item each. A multi-day travel itinerary becomes one item per flight or hotel stay.
- Do not output duplicates of the same event even if it appears in both the body and a PDF; prefer the PDF quote.
- Title format: short and specific, e.g. "FP1 - Barcelona", "Flight SIN-BCN SQ378", "Hotel: Hilton Diagonal Mar (check-in)".
- confidence: 90+ when date, time and meaning are unambiguous; lower when anything is inferred.
- If there is nothing schedulable, return an empty list.`;

export async function extractItems(input: {
  subject: string;
  from: string;
  sentAt: Date;
  sources: Source[];
}): Promise<{ items: Item[]; dropped: { title: string; reason: string }[]; summary: string }> {
  const client = new Anthropic({ apiKey: env.anthropicApiKey });
  const corpus = input.sources
    .map((s) => `===== SOURCE: ${s.name} =====\n${s.text.slice(0, 60_000)}`)
    .join("\n\n");

  const user = `Email subject: ${input.subject}
From: ${input.from}
Sent: ${input.sentAt.toISOString()}

${corpus}

You must call the report_items tool exactly once with every item found (an empty list if none). Do not write prose.`;

  const res = await client.messages.stream({
    model: env.aiModel,
    max_tokens: 32000,
    system: SYSTEM,
    tools: [{ name: "report_items", description: "Report every schedule item found.", input_schema: z.toJSONSchema(OutputSchema) as Anthropic.Tool["input_schema"] }],
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: user }],
  }).finalMessage();
  const call = res.content.find((c) => c.type === "tool_use");
  if (!call || call.type !== "tool_use") {
    const prose = res.content.map((c) => (c.type === "text" ? c.text : "")).join("").slice(0, 200);
    throw new Error(`AI did not call report_items (stop: ${res.stop_reason}) ${prose}`);
  }
  const parsed = OutputSchema.safeParse(call.input);
  if (!parsed.success) throw new Error(`AI output did not match schema: ${parsed.error.message.slice(0, 300)}`);

  const items: Item[] = [];
  const dropped: { title: string; reason: string }[] = [];
  for (const it of parsed.data.items) {
    const src = input.sources.find((s) => s.name === it.sourceName) ?? input.sources[0];
    if (!quoteFound(src.text, it.sourceQuote)) {
      dropped.push({ title: it.title, reason: "quote not found in source" });
      continue;
    }
    it.start = cleanLocal(it.start);
    it.end = it.end ? cleanLocal(it.end) : null;
    if (!validLocal(it.start)) {
      dropped.push({ title: it.title, reason: `bad start ${it.start}` });
      continue;
    }
    if (it.end && !validLocal(it.end)) it.end = null;
    if (!validZone(it.timezone)) it.timezone = env.timezone;
    if (toInstant(it.start, it.timezone).getTime() < input.sentAt.getTime() - 86_400_000 * 2) {
      dropped.push({ title: it.title, reason: "already in the past" });
      continue;
    }
    if (it.confidence < MIN_CONFIDENCE) {
      dropped.push({ title: it.title, reason: `low confidence ${it.confidence}` });
      continue;
    }
    items.push({ ...it, sourceName: src.name });
  }
  return { items, dropped, summary: parsed.data.summary };
}

export const MIN_CONFIDENCE = 60;

// "2026-11-05T09:00:00+01:00" or "...Z" -> "2026-11-05T09:00" (zone handled separately)
export function cleanLocal(s: string): string {
  let t = s.trim().replace(/(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/i, "");
  t = t.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}$/, "$1");
  if (/^\d{4}-\d{2}-\d{2}T00:00$/.test(t) === false && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t)) return t;
  return t;
}
export function validLocal(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s) && !Number.isNaN(Date.parse(s));
}
export function validZone(z: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return true; } catch { return false; }
}

// Whitespace-insensitive, case-insensitive containment check.
export function quoteFound(source: string, quote: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  return norm(source).includes(norm(quote));
}

// Same event from two emails should collapse to one pending item.
export function fingerprint(it: Pick<Item, "title" | "start" | "kind">): string {
  const t = it.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return createHash("sha1").update(`${it.kind}|${t}|${it.start.slice(0, 16)}`).digest("hex").slice(0, 20);
}

// Convert the AI's local ISO string + zone into a real instant.
export function toInstant(local: string, zone: string): Date {
  local = cleanLocal(local);
  if (/^\d{4}-\d{2}-\d{2}$/.test(local)) local += "T00:00";
  if (!validLocal(local)) throw new Error(`bad local time ${local}`);
  // Find the UTC offset for that zone at that wall-clock time.
  const guess = new Date(local + "Z");
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const parts = Object.fromEntries(fmt.formatToParts(guess).map((p) => [p.type, p.value]));
  const asIfUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = asIfUtc - guess.getTime();
  return new Date(guess.getTime() - offset);
}
