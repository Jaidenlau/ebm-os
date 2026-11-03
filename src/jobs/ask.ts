import Anthropic from "@anthropic-ai/sdk";
import { env } from "@/lib/env";
import { upcoming } from "./views";
import { recentInvoices } from "./invoices";
import { buildBrief, briefText } from "./brief";
import { fmtWhen } from "@/lib/format";
import { recordUsage } from "@/lib/ai-usage";
import { log } from "@/lib/activity";
import { asksForPage, staffList, nameOf } from "./asks";
import { gmailLink } from "@/connectors/google";
import { needsYouForPage } from "./triage";
import { fleetStatus } from "./fleet";
import { listEvents } from "./events";

async function waitingContext(): Promise<string> {
  const [rows, staff] = await Promise.all([asksForPage(), staffList()]);
  return rows
    .map((a) => `- ${nameOf(a.person, staff)}${a.people.length > 1 ? ` (with ${a.people.slice(1).map((p) => nameOf(p, staff)).join(", ")})` : ""} | ${a.what} | asked ${a.askedAt.toISOString().slice(0, 10)}${a.dueDate ? ` | due ${a.dueDate}` : ""} | ${a.status}${a.repliedAt && a.status !== "waiting" ? ` ${a.repliedAt.toISOString().slice(0, 10)}` : ""}${a.emailId ? ` | ${gmailLink(a.emailId)}` : ""}`)
    .join("\n");
}

// "What's due this week?" "When's my flight to Milan?" Answers come ONLY from what EBM OS holds
// (his calendar, his bills, today's brief), in a few plain sentences, with the email links.
// Cheap model; a question costs a fraction of a cent.

const money = (n: number | null, c: string | null) => (n == null ? "amount unclear" : `${c ?? ""} ${n.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`.trim());

export async function context(): Promise<string> {
  const [items, bills, brief] = await Promise.all([upcoming(180), recentInvoices(45), buildBrief()]);
  const cal = items
    .slice(0, 250)
    .map((i) => `- ${fmtWhen(i.startAt, i.endAt, i.allDay, i.timezone)} (${i.timezone}) | ${i.title} | ${i.kind}${i.location ? ` | ${i.location}` : ""} | from email "${i.emailSubject}"${i.emailFrom ? ` (${i.emailFrom})` : ""} | ${i.sourceLink}`)
    .join("\n");
  const inv = bills
    .filter((b) => !b.dismissedAt)
    .map((b) => `- ${b.vendor} | ${money(b.amount, b.currency)} | ${b.kind}${b.finalNotice ? " FINAL NOTICE" : ""} | due ${b.dueDate ?? "not stated"} | ${b.paidAt ? "marked paid" : b.status === "in_xero" ? "in Xero, unpaid" : b.status === "not_in_xero" ? "not in Xero" : "unpaid"}${b.entity ? ` | ${b.entity}` : ""} | arrived ${b.receivedAt.toISOString().slice(0, 10)}${b.sourceLink ? ` | ${b.sourceLink}` : ""}`)
    .join("\n");
  const waiting = await waitingContext().catch(() => "");
  const confirm = await needsYouForPage().then((r) => r.rows.filter((x) => x.status === "open").map((x) => `- ${x.priority} | ${x.why} | from ${x.from.replace(/<.*>/, "").trim()} | ${x.receivedAt.toISOString().slice(0, 10)}${x.dueDate ? ` | by ${x.dueDate}` : ""} | ${gmailLink(x.emailId)}`).join("\n")).catch(() => "");
  const fleet = await fleetStatus().then((f) => (f ? f.cars.map((c) => `- ${c.car.tab} (${[c.car.brand, c.car.model].filter(Boolean).join(" ")}): ${c.state === "expired" ? "CAN'T RACE. " : ""}${c.parts.filter((p) => p.required).map((p) => `${p.name} ${p.expiry ?? "no date"} (${p.state})`).join(", ")}`).join("\n") : "")).catch(() => "");
  const events = await listEvents().then((r) => r.map((e) => `- ${e.name} | ${e.startDate} to ${e.endDate}${e.venue ? ` | ${e.venue}` : ""} | ${e.status} | cars: ${e.cars.map((c) => `${c.tab}${c.driver ? ` (${c.driver})` : ""}`).join(", ") || "none"} | crew: ${e.crew.map((c) => c.name).join(", ") || "none"} | ${e.blocked ? `CAN'T RACE: ${e.checks.filter((c) => !c.ok).map((c) => `${c.tab} (${c.blockers.map((b) => `${b.part} ${b.why}`).join("; ")})`).join(", ")}` : "all cars legal"}`).join("\n")).catch(() => "");
  return `EVENTS (race weekends and tests)\n${events || "(none yet)"}\n\nTO CONFIRM (emails that need him, P1 = today)\n${confirm || "(nothing)"}\n\nCAR PARTS AND EXPIRY DATES (from the vehicle data sheet)\n${fleet || "(not read yet)"}\n\nTEAM TASKS (what he asked his team for; status waiting = no answer yet)\n${waiting || "(nothing)"}\n\nTODAY'S BRIEF\n${briefText(brief)}\n\nCALENDAR (next 6 months, soonest first)\n${cal || "(nothing)"}\n\nBILLS (last 45 days)\n${inv || "(none)"}`;
}

const SYSTEM = `You are Timmy, the assistant inside EBM OS for ${env.principal}, a racing driver and team owner. Answer his question using ONLY the records below. Be short: one to four plain sentences, no bullet points unless he asks for a list, no headings. Give dates as "Wed 5 Nov, 10:30". Give money with its currency. When you mention something from an email, put its link on its own line after the sentence. If the records don't contain the answer, say so in one sentence and suggest where he could look. Never invent dates, amounts or names. Today is ${new Date().toISOString().slice(0, 10)} (${env.timezone}).`;

export async function ask(question: string, history: { role: "user" | "assistant"; content: string }[] = []): Promise<string> {
  const client = new Anthropic({ apiKey: env.anthropicApiKey, maxRetries: 2 });
  const records = await context();
  const res = await client.messages
    .stream({
      model: env.aiModel,
      max_tokens: 600,
      system: [{ type: "text", text: SYSTEM }, { type: "text", text: `RECORDS\n${records}` }],
      messages: [...history.slice(-6), { role: "user", content: question }],
    })
    .finalMessage();
  recordUsage(`${env.aiModel} ask`, res.usage);
  const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("").trim();
  await log("earl", "ask", { question: question.slice(0, 200) });
  return text;
}
