import { z } from "zod";
import { callTool } from "./extract";
import { env } from "./env";
import { quoteFound, addDaysYmd, ymdInZone } from "./verify";
import type { TriageAction } from "@/db/schema";

// "Needs you": the chief-of-staff read of an email. How much does it need Earl HIMSELF, why, and what
// could he do next. Strict on purpose: his goal is 30-45 minutes a day, so most email must be P3.

// Automated senders never need him: decided by rule, no AI, no cost.
const AUTOMATED = /(^|[<\s"])(no-?reply|do-?not-?reply|donotreply|notifications?|notify|alerts?|newsletters?|news|mailer-daemon|postmaster|marketing|promo(tions)?|digest|updates?|hello|team|support|billing|receipts?|invoices?|accounts?-?noreply|order-update|shipment-tracking|auto-confirm|ship-confirm)@|@(fsinsight|fundstratdirect)\.com|@(e\.|em\d*\.|email\.|mail\.|news\.|mailer\.|bounce\.|info\.)|@(linkedin|facebookmail|instagram|twitter|x|youtube|medium|substack|mailchimp|hubspot|sendgrid)\./i;
export function isAutomated(from: string, subject: string): boolean {
  if (/(^|\s)(newsletter|webinar|unsubscribe|% off|sale ends|your weekly|digest)\b/i.test(subject)) return true;
  // Billing addresses send real bills; those are P3 here because the bill flow (alerts, Hubdoc) handles them.
  return AUTOMATED.test(from);
}

export const TriageSchema = z.object({
  priority: z.enum(["P1", "P2", "P3"]),
  needsYou: z.boolean().describe("True only if Earl himself must decide, approve, sign, pay or answer."),
  why: z.string().describe("One plain line, under 15 words: who wants what, and why it matters."),
  actions: z
    .array(z.object({ label: z.string().describe("Button text, under 6 words"), kind: z.enum(["reply", "delegate", "calendar", "pay", "read"]), who: z.string().nullable().describe("For delegate: the staff member's first name. Else null.") }))
    .describe("Up to 3 concrete next steps, best first."),
  dueDate: z.string().nullable().describe("YYYY-MM-DD if the email gives a deadline for Earl, else null"),
  dueQuote: z.string().nullable().describe("The exact words that give that deadline, else null"),
});
export type RawTriage = z.infer<typeof TriageSchema>;

export const TEAM = [
  { name: "Andrew", role: "General Manager (operations, logistics, workshop, payments chasing)" },
  { name: "Ben", role: "commercial and finance (customers, payments, proposals)" },
  { name: "Match", role: "accounts and admin for EBM Asia" },
  { name: "Bruce", role: "engineering and workshop projects" },
  { name: "Casey", role: "engineering and reports" },
];

export function triageSystem(): string {
  return `You are the chief of staff for Earl Bamber, racing driver and owner of Earl Bamber Motorsport (EBM: Porsche Carrera Cup Asia and GT racing teams) and Pioneer Sport. He wants to spend only 30-45 minutes a day on email, so you decide how much each email needs HIM.

P1: Earl himself must decide, approve, sign, pay or answer within about 2 days; or there is a money, legal, safety or reputation risk; or someone important to the business (manufacturer, series organiser, sponsor, customer, partner, bank, lawyer) is waiting on him personally.
P2: worth his attention this week, or his team could handle it but he should know.
P3: everything else: notifications, newsletters, marketing, receipts, automated mail, FYI copies, social, things already handled. Most email is P3. Only a few emails a day are P1.

His team (anything they can handle should be delegated, not done by Earl):
${TEAM.map((t) => `- ${t.name}: ${t.role}`).join("\n")}

Rules:
- why: plain words, no jargon, under 15 words. Say who and what, e.g. "Porsche wants the 2027 entry signed by Friday".
- actions: up to 3, the best first. reply = Earl answers; delegate = hand to a named team member; calendar = put a date in his calendar; pay = a bill to pay; read = just read it. P3 gets at most one action.
- dueDate only when the email gives a deadline, worked out from the received date; dueQuote must be the exact words.
- Bills and invoices are tracked elsewhere: a normal bill is P3 with action pay, unless it is a final notice or very large (P2).
- If the conversation shows Earl or his team already answered, it is P3.`;
}

export function triagePrompt(input: { from: string; to: string; subject: string; receivedAt: Date; text: string; earlier: string; attachments: string[]; found: string[]; contacts: string[] }): string {
  const z = env.timezone;
  return [
    `RECEIVED: ${new Intl.DateTimeFormat("en-GB", { timeZone: z, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(input.receivedAt)} (${z})`,
    `FROM: ${input.from}`,
    `TO: ${input.to}`,
    `SUBJECT: ${input.subject}`,
    input.attachments.length ? `ATTACHMENTS: ${input.attachments.join(", ")}` : "",
    input.found.length ? `EBM OS ALREADY FOUND: ${input.found.join("; ")}` : "",
    input.contacts.length ? `PEOPLE EARL ACTUALLY REPLIES TO (a sign they matter): ${input.contacts.join(", ")}` : "",
    "",
    `===== EMAIL =====\n${input.text || "(empty)"}`,
    input.earlier ? `\n===== EARLIER IN THE CONVERSATION =====\n${input.earlier}` : "",
  ]
    .filter((l) => l !== "")
    .join("\n");
}

export type Triage = { priority: "P1" | "P2" | "P3"; needsYou: boolean; why: string; actions: TriageAction[]; dueDate: string | null };

export function checkTriage(raw: RawTriage, ctx: { text: string; receivedAt: Date }): Triage {
  const names = new Set(TEAM.map((t) => t.name.toLowerCase()));
  const actions: TriageAction[] = [];
  for (const a of raw.actions) {
    const label = a.label.replace(/\s+/g, " ").trim().slice(0, 40);
    if (!label) continue;
    const who = a.who ? a.who.trim().split(/\s+/)[0] : null;
    if (a.kind === "delegate" && (!who || !names.has(who.toLowerCase()))) continue; // only to real team members
    if (actions.some((x) => x.kind === a.kind && x.who === (a.kind === "delegate" ? who : null))) continue;
    actions.push({ label, kind: a.kind, who: a.kind === "delegate" ? who!.charAt(0).toUpperCase() + who!.slice(1).toLowerCase() : null });
  }
  const day = ymdInZone(ctx.receivedAt, env.timezone);
  const due =
    raw.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(raw.dueDate) && raw.dueDate >= addDaysYmd(day, -1) && raw.dueDate <= addDaysYmd(day, 180) && raw.dueQuote && quoteFound(ctx.text, raw.dueQuote) ? raw.dueDate : null;
  const priority = raw.priority;
  return {
    priority,
    needsYou: raw.needsYou && priority !== "P3",
    why: raw.why.replace(/\s+/g, " ").trim().slice(0, 160) || "(no reason given)",
    actions: actions.slice(0, priority === "P3" ? 1 : 3),
    dueDate: due,
  };
}

export async function triageEmail(input: Parameters<typeof triagePrompt>[0]): Promise<Triage> {
  const raw = await callTool(triageSystem(), triagePrompt(input), "report_triage", TriageSchema, { model: env.aiModel });
  return checkTriage(raw, { text: `${input.subject}\n${input.text}`, receivedAt: input.receivedAt });
}

// ---------- reply drafts ----------

export const DraftSchema = z.object({ body: z.string().describe("The reply, ready to send, signed off the way Earl signs off.") });

export function draftSystem(samples: string[]): string {
  return `You write email replies for Earl Bamber, racing driver and owner of Earl Bamber Motorsport. Write exactly as he writes: short, friendly, direct, plain words, no corporate phrases, usually "Hi <first name>," then 1 to 4 short lines, then "Thanks" and "Earl" on separate lines. Never invent facts, numbers, dates or commitments he hasn't made: where a decision or a fact is needed from him, put it in [square brackets] for him to fill in.

How he writes (his real emails):
${samples.map((s, i) => `--- ${i + 1} ---\n${s}`).join("\n")}`;
}

export function draftPrompt(input: { from: string; subject: string; text: string; earlier: string; intent: string | null; delegateTo: string | null }): string {
  const task = input.delegateTo
    ? `Write a short email from Earl to ${input.delegateTo} on his team, handing this over: what to do and by when if known. ${input.intent ? `Earl wants: ${input.intent}.` : ""}`
    : `Write Earl's reply to this email. ${input.intent ? `Earl wants to: ${input.intent}.` : "Reply sensibly; leave any decision in [brackets]."}`;
  return `${task}\n\nFROM: ${input.from}\nSUBJECT: ${input.subject}\n\n===== EMAIL =====\n${input.text}\n${input.earlier ? `\n===== EARLIER =====\n${input.earlier.slice(0, 1500)}` : ""}`;
}

export async function draftReply(samples: string[], input: Parameters<typeof draftPrompt>[0]): Promise<string> {
  const r = await callTool(draftSystem(samples), draftPrompt(input), "write_reply", DraftSchema, { model: env.aiModelDense });
  return r.body.replace(/—/g, ",").trim();
}
