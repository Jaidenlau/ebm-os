import { requireSession } from "@/lib/session";
import { recentInvoices } from "@/jobs/invoices";
import { env } from "@/lib/env";
import { ymdInZone } from "@/lib/verify";
import Bills, { type BillRow } from "./Bills";
import { routes, isOwnInvoice, routeFor } from "@/jobs/hubdoc";

export const dynamic = "force-dynamic";

type Inv = Awaited<ReturnType<typeof recentInvoices>>[number];

const money = (n: number | null, c: string | null) => (n == null ? "amount unclear" : `${c ?? ""} ${n.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`.trim());
const day = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const when = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, day: "numeric", month: "short" }).format(d);

// Every bill in plain words: what it is, where it stands, what to do, how to check it.
export function describe(i: Inv, today: string, entities: string[] = []): BillRow {
  const isReceipt = i.kind === "receipt";
  const ours = i.source === "email" && isOwnInvoice(i.vendor) && !routeFor(i.billTo);
  const what = ours ? "Your invoice to a customer" : isReceipt ? "Paid" : i.kind === "statement" ? "Statement" : i.kind === "reminder" ? "Payment reminder" : i.kind === "payment_request" ? "Payment request" : "Bill";
  const paid = !!i.paidAt || i.status === "paid";
  const checked = !!i.checkedAt;
  const parts: string[] = [];
  let tone: BillRow["tone"] = "none";
  let dueText: string | null = null;
  if (isReceipt) { parts.push(`paid ${when(i.receivedAt)}`); tone = "grey"; }
  else if (paid) { parts.push("paid"); tone = "grey"; }
  else {
    if (i.finalNotice) { parts.push("FINAL NOTICE"); tone = "red"; }
    if (i.dueDate) {
      const d = Math.round((Date.parse(i.dueDate) - Date.parse(today)) / 86_400_000);
      if (d < 0) { dueText = `${-d} day${-d === 1 ? "" : "s"} overdue`; tone = "red"; }
      else if (d === 0) { dueText = "due today"; tone = "red"; }
      else if (d <= 7) { dueText = `due ${day(i.dueDate)}, in ${d} day${d === 1 ? "" : "s"}`; if (tone === "none") tone = "amber"; }
      else dueText = `due ${day(i.dueDate)}`;
      parts.push(dueText);
    } else parts.push("no due date given");
    parts.push("not paid yet");
    if (i.forwardedTo) parts.push(`sent to ${i.forwardedTo}'s Xero`);
    else if (i.status === "not_in_xero") { parts.push("not in Xero"); tone = "red"; }
    if (!i.verified && i.source === "email" && !checked) { parts.push("amount needs checking"); if (tone === "none") tone = "amber"; }
    if (checked && tone !== "red") tone = "none";
  }
  const xeroText =
    i.source === "xero" ? `It's already in ${i.xeroTenant ?? "Xero"}, waiting to be paid.`
    : i.status === "in_xero" ? "The accountant has it in Xero, waiting to be paid."
    : i.status === "not_in_xero" ? "It hasn't shown up in Xero after 3 days, so the accountant may not have it."
    : "It isn't in Xero yet. It usually appears within a day or two.";
  const whatToDo =
    i.finalNotice ? "Pay it or call them today. A final notice means they're about to escalate."
    : i.status === "not_in_xero" ? "Forward the email to your accounts inbox so it gets into Xero, or press Mark as paid if it's already dealt with."
    : dueText?.includes("overdue") ? "It's late. Check with accounts whether it's been paid, then press Mark as paid."
    : "Nothing urgent. When it's paid, press Mark as paid so it drops off this list.";
  const howToCheck = "Open the email and look for the total. It should match the amount above. If it does, press Checked. If not, the right total is in the email; tell Jaiden and we'll fix the reading.";
  return {
    id: i.id, vendor: i.vendor, amount: money(i.amount, i.currency), what, line: parts.join(" · "), tone,
    arrived: when(i.receivedAt), via: i.source === "xero" ? "in Xero" : "by email",
    billTo: i.billTo, number: i.invoiceNumber, entity: i.entity, entityReason: i.entityReason, quote: i.quote, link: i.sourceLink,
    dueText, xeroText, paid, checked, verified: i.verified, isReceipt, whatToDo, howToCheck,
    hubdoc: { sentTo: i.forwardedTo, error: i.forwardError, canSend: !ours && i.source === "email" && !!i.emailId && !i.forwardedTo, entities },
  };
}

export default async function MoneyPage() {
  await requireSession();
  const today = ymdInZone(new Date(), env.timezone);
  const list = (await recentInvoices(21)).filter((i) => i.kind !== "quote" && !i.dismissedAt);
  const entities = (await routes()).filter((r) => r.address).map((r) => r.entity);
  const rows = list.map((i) => describe(i, today, entities));
  const order = { red: 0, amber: 1, none: 2, grey: 3 };
  rows.sort((a, b) => order[a.tone] - order[b.tone]);
  return (
    <div className="space-y-7">
      <h1 className="text-2xl font-bold">Bill Status</h1>
      {rows.length === 0 && <p className="text-neutral-500 py-10 text-center">No bills in the last three weeks.</p>}
      <Bills open={rows.filter((r) => r.tone !== "grey")} done={rows.filter((r) => r.tone === "grey")} />
    </div>
  );
}
