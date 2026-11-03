import { z } from "zod";
import { createHash } from "node:crypto";
import { callTool } from "./extract";
import { env } from "./env";
import { norm, quoteFound, addDaysYmd, ymdInZone } from "./verify";

// What Earl asked his team for, read from the emails he SENDS. Same rule as the rest of EBM OS:
// every request must come with Earl's exact words, which are checked, so nothing is made up.

export type Staff = { name: string; email: string; phone?: string };

export const STAFF_DOMAIN = "earlbambermotorsport.com";
export const DEFAULT_STAFF: Staff[] = [
  { name: "Andrew", email: "andrew@earlbambermotorsport.com" },
  { name: "Ben", email: "ben@earlbambermotorsport.com" },
  { name: "Match", email: "matchcwc@gmail.com" },
  { name: "Bruce", email: "bruce@earlbambermotorsport.com" },
  { name: "Casey", email: "casey@earlbambermotorsport.com" },
  { name: "Kyle", email: "kyle@earlbambermotorsport.com" },
];

const ADDR = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
export function addresses(header: string): string[] {
  return [...new Set((header.match(ADDR) ?? []).map((a) => a.toLowerCase()))];
}
export const addressOf = (from: string) => addresses(from)[0] ?? "";

// The staff an email went to. Anyone at the team's own domain counts, even if not on the list yet.
export function staffIn(header: string, list: Staff[], self: string[] = []): Staff[] {
  const me = new Set(self.map((s) => s.toLowerCase()));
  const out: Staff[] = [];
  for (const a of addresses(header)) {
    if (me.has(a)) continue;
    const known = list.find((s) => s.email.toLowerCase() === a);
    if (known) out.push(known);
    else if (a.endsWith(`@${STAFF_DOMAIN}`)) {
      const local = a.split("@")[0];
      if (/^(earl|no-?reply)$/.test(local)) continue;
      out.push({ name: local.charAt(0).toUpperCase() + local.slice(1), email: a });
    }
  }
  return out;
}

// Where Earl's own words end: his signature, the legal footer, or the start of the quoted / forwarded email.
const HISTORY = [
  /^[ \t]*On [^\n]{0,250}(?:\n[^\n]{0,250}){0,2}?wrote:[ \t]*$/m, // Gmail / Apple reply
  /^[ \t]*-{2,}\s*Original Message\s*-{2,}/im,
  /^[ \t]*-{3,}\s*Forwarded message\s*-{3,}/im,
  /^[ \t]*Begin forwarded message:/im,
  /^[ \t]*_{10,}[ \t]*\n[ \t]*From: /m, // Outlook
  /^[ \t]*From: [^\n]+\n[ \t]*(?:Sent|Date): /m,
];
const SIGNATURE = [
  /^[ \t]*This email and any files transmitted with it are confidential/im,
  /^[ \t]*\[image: Earl Bamber\]/im,
  /^[ \t]*<https?:\/\/(?:www\.)?earlbambermotorsport\.com\/?>[ \t]*$/im,
  /^[ \t]*Get Outlook for (?:iOS|Android)/im,
  /^[ \t]*Sent from my (?:iPhone|iPad|mobile|phone)/im,
];
const first = (text: string, res: RegExp[]) => Math.min(text.length, ...res.map((re) => re.exec(text)?.index ?? text.length));

export function ownWords(body: string): { own: string; earlier: string; forwarded: boolean } {
  const history = first(body, HISTORY);
  const own = body
    .slice(0, Math.min(history, first(body, SIGNATURE)))
    .split("\n")
    .filter((l) => !/^\s*>/.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const rest = body.slice(history);
  const earlier = rest.replace(/^> ?/gm, "").replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, "\n\n").trim().slice(0, 3000);
  const forwarded = /^[ \t]*(?:-{3,}\s*Forwarded message|Begin forwarded message:|_{10,}\s*\n\s*From: )/im.test(rest.slice(0, 200));
  return { own: own.slice(0, 6000), earlier, forwarded };
}

// "Thanks\n\nEarl" or nothing at all: a forward with no note.
export function noNote(own: string): boolean {
  return own.replace(/\b(thanks|thank you|cheers|regards|best|earl|fyi|hi|hey|mate|guys|all)\b/gi, "").replace(/[\s,.!-]/g, "").length < 3;
}

export const AskSchema = z.object({
  asks: z.array(
    z.object({
      people: z.array(z.string()).describe("Email addresses (from STAFF) of who must act. Several only when the request is to the group."),
      what: z.string().describe("What they need to do: short plain English, starts with a verb, names the thing. Under 12 words."),
      quote: z.string().describe("The exact words the request is in, copied word for word, under 200 characters."),
      due: z.string().nullable().describe("YYYY-MM-DD when a deadline is stated or clearly meant, else null."),
      dueQuote: z.string().nullable().describe("The exact words that give the deadline, else null."),
      sameAs: z.string().nullable().describe("The id of an OPEN REQUEST below that this repeats or chases, else null."),
    }),
  ),
});
export type RawAsk = z.infer<typeof AskSchema>["asks"][number];

export const ASK_SYSTEM = `You help Earl Bamber, owner of a motorsport team, keep track of what he has asked his staff to do, so he can see who hasn't come back to him.
You read ONE email Earl sent. List every request Earl makes of a staff member: something to do, send, book, check, arrange, find out or fix, or a question he wants an answer to.

Rules:
- Requests come from EARL'S WORDS only. The EARLIER MESSAGES are context, to understand what "that" or "it" means. Never take a request from them, except in the forward case below.
- Only people on the STAFF list. Use the greeting and names to decide who: "Hi Bruce" means Bruce; "Andrew, could you..." means Andrew. A request with no name goes to the person in To. A request to the group ("Hi guys", "one question for everyone") lists everyone in To.
- Not requests: thanks, updates or information Earl gives, things Earl says HE will do ("I'll check with Ben"), optional offers ("let me know if you want anything changed", "any questions let me know"), compliments, requests to people not on the list.
- what: plain words a busy person understands at a glance, e.g. "Check the shipping timeline with DSV", "Confirm when the GT3R funds arrive". Include the key detail (amount, place, car). Don't start with the person's name, don't mention Earl, leave the deadline out (it goes in due), and no \"today\" or \"tomorrow\" (they go out of date).
- quote: copied exactly, character for character, from where the request is.
- due: only if Earl gives a deadline or a time it's needed by ("by Friday", "today", "before Adelaide" only if that date is known). Work out relative days from the SENT date. "asap" or "soon" is not a date: due null.
- If it repeats or chases one of the OPEN REQUESTS listed, set sameAs to that id.
- Forward case: when Earl forwarded an email with NO note of his own, he is handing it over. List one request only if the forwarded email clearly needs someone to act or reply (arrange a collection, answer a supplier, pay, confirm). The quote then comes from the forwarded email. Notifications, newsletters, tracking emails and documents sent for information are not requests.
- No requests: return an empty list. Do not invent.`;

export function askPrompt(input: { subject: string; sentAt: Date; to: string; cc: string; staff: Staff[]; open: { id: string; who: string; what: string; askedAt: Date }[]; own: string; earlier: string; forwarded: boolean }): string {
  const z = env.timezone;
  const sent = new Intl.DateTimeFormat("en-GB", { timeZone: z, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(input.sentAt);
  return [
    `SENT: ${sent} (${z}), that is ${ymdInZone(input.sentAt, z)}`,
    `SUBJECT: ${input.subject}`,
    `TO: ${input.to}`,
    input.cc ? `CC: ${input.cc}` : "",
    `STAFF: ${input.staff.map((s) => `${s.name} <${s.email}>`).join(", ")}`,
    `OPEN REQUESTS IN THIS CONVERSATION: ${input.open.length ? "\n" + input.open.map((o) => `- id ${o.id}: ${o.who}: ${o.what} (asked ${o.askedAt.toISOString().slice(0, 10)})`).join("\n") : "none"}`,
    "",
    `===== EARL'S WORDS =====\n${input.own || "(no note: he only forwarded the email below)"}`,
    "",
    input.earlier ? `===== EARLIER MESSAGES${input.forwarded ? " (the forwarded email)" : " (context only)"} =====\n${input.earlier}` : "",
  ]
    .filter((l) => l !== "")
    .join("\n");
}

export type FoundAsk = { people: string[]; what: string; quote: string; due: string | null; sameAs: string | null; fromForward: boolean };

// Keep only what can be trusted: real staff, Earl's exact words, a real date.
export function checkAsks(raw: RawAsk[], ctx: { own: string; earlier: string; staff: Staff[]; sentAt: Date; openIds: string[] }): { asks: FoundAsk[]; dropped: { what: string; reason: string }[] } {
  const asks: FoundAsk[] = [];
  const dropped: { what: string; reason: string }[] = [];
  const emails = new Set(ctx.staff.map((s) => s.email.toLowerCase()));
  const sentDay = ymdInZone(ctx.sentAt, env.timezone);
  const bare = noNote(ctx.own);
  for (const a of raw) {
    const what = plainWhat(a.what);
    const people = [...new Set(a.people.map((p) => addressOf(p) || p.toLowerCase()))].filter((p) => emails.has(p));
    if (!what) continue;
    if (!people.length) { dropped.push({ what, reason: `not for staff (${a.people.join(", ")})` }); continue; }
    const inOwn = quoteFound(ctx.own, a.quote);
    const inForward = bare && quoteFound(ctx.earlier, a.quote);
    if (!inOwn && !inForward) { dropped.push({ what, reason: `quote not found: "${a.quote.slice(0, 80)}"` }); continue; }
    let due: string | null = null;
    if (a.due && /^\d{4}-\d{2}-\d{2}$/.test(a.due) && !Number.isNaN(Date.parse(a.due + "T12:00:00Z")) && a.due >= addDaysYmd(sentDay, -1) && a.due <= addDaysYmd(sentDay, 365)) {
      const src = inOwn ? ctx.own : ctx.earlier;
      if (a.dueQuote && quoteFound(src, a.dueQuote)) due = a.due;
    }
    const sameAs = a.sameAs && ctx.openIds.includes(a.sameAs) ? a.sameAs : null;
    const key = `${people.join(",")}|${norm(what)}`;
    if (asks.some((x) => `${x.people.join(",")}|${norm(x.what)}` === key)) continue;
    asks.push({ people, what, quote: a.quote.trim().slice(0, 300), due, sameAs, fromForward: !inOwn });
  }
  return { asks, dropped };
}

// Written for Earl to read: "Tell Earl when the funds arrive" -> "Confirm when the funds arrive".
export function plainWhat(s: string): string {
  return s
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:tell|let|inform|update) earl(?: know)?\b/i, "Confirm")
    .replace(/\bEarl's\b/g, "your")
    .replace(/\bEarl\b/g, "you")
    .slice(0, 140);
}

export function askFingerprint(emailId: string, a: { people: string[]; what: string }): string {
  return createHash("sha256").update(`${emailId}|${a.people.join(",")}|${norm(a.what)}`).digest("hex").slice(0, 32);
}

export async function extractAsks(input: Parameters<typeof askPrompt>[0], opts: { model?: string } = {}) {
  const res = await callTool(ASK_SYSTEM, askPrompt(input), "report_requests", AskSchema, { model: opts.model ?? env.aiModel });
  return checkAsks(res.asks, { own: input.own, earlier: input.earlier, staff: input.staff, sentAt: input.sentAt, openIds: input.open.map((o) => o.id) });
}
