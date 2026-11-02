import { requireSession } from "@/lib/session";
import { recentInvoices } from "@/jobs/invoices";
import { env } from "@/lib/env";
import { ymdInZone } from "@/lib/verify";

export const dynamic = "force-dynamic";

type Inv = Awaited<ReturnType<typeof recentInvoices>>[number];

const money = (n: number | null, c: string | null) => (n == null ? "amount unclear" : `${c ?? ""} ${n.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`.trim());
const day = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const when = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, day: "numeric", month: "short" }).format(d);

// One plain sentence per bill: what it is, whether it's paid, when it's due, and whether the
// accountant has it. Red = act now. Amber = check. Grey = done or nothing to do.
export function describe(i: Inv, today: string): { line: string; tone: "red" | "amber" | "grey" | "none"; what: string } {
  const what =
    i.kind === "receipt" ? "Paid" : i.kind === "statement" ? "Statement" : i.kind === "reminder" ? "Payment reminder" : i.kind === "payment_request" ? "Payment request" : "Bill";
  if (i.kind === "receipt") return { line: `Paid ${when(i.receivedAt)}. Nothing to do.`, tone: "grey", what };
  if (i.status === "paid") return { line: "Paid in Xero. Nothing to do.", tone: "grey", what };
  const parts: string[] = [];
  let tone: "red" | "amber" | "grey" | "none" = "none";
  if (i.finalNotice) { parts.push("FINAL NOTICE"); tone = "red"; }
  if (i.dueDate) {
    const d = Math.round((Date.parse(i.dueDate) - Date.parse(today)) / 86_400_000);
    if (d < 0) { parts.push(`${-d} day${-d === 1 ? "" : "s"} overdue`); tone = "red"; }
    else if (d === 0) { parts.push("due today"); tone = "red"; }
    else if (d <= 7) { parts.push(`due ${day(i.dueDate)} (${d} day${d === 1 ? "" : "s"})`); if (tone === "none") tone = "amber"; }
    else parts.push(`due ${day(i.dueDate)}`);
  } else parts.push("no due date given");
  if (i.status === "in_xero") parts.push(i.source === "xero" ? `in ${i.xeroTenant ?? "Xero"}, not paid yet` : "with the accountant in Xero, not paid yet");
  else if (i.status === "not_in_xero") { parts.push("not in Xero after 3 days, may have been missed"); tone = "red"; }
  else parts.push("not paid yet, not in Xero yet");
  if (i.entity && i.source === "email") parts.push(`looks like ${i.entity}`);
  if (!i.verified && i.source === "email") { parts.push("amount needs checking"); if (tone === "none") tone = "amber"; }
  return { line: parts.join(" · "), tone, what };
}

const DOT = { red: "bg-red-600", amber: "bg-amber-400", grey: "bg-neutral-300", none: "bg-transparent" };

export default async function MoneyPage() {
  await requireSession();
  const today = ymdInZone(new Date(), env.timezone);
  const list = (await recentInvoices(21)).filter((i) => i.kind !== "quote");
  const rows = list.map((i) => ({ i, d: describe(i, today) }));
  const order = { red: 0, amber: 1, none: 2, grey: 3 };
  rows.sort((a, b) => order[a.d.tone] - order[b.d.tone] || (a.i.dueDate ?? "9").localeCompare(b.i.dueDate ?? "9") || b.i.receivedAt.getTime() - a.i.receivedAt.getTime());
  const open = rows.filter((r) => r.d.tone !== "grey");
  const done = rows.filter((r) => r.d.tone === "grey");

  const Row = ({ i, d }: { i: Inv; d: ReturnType<typeof describe> }) => (
    <li>
      <details>
        <summary className="flex items-center gap-3 px-4 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
          <span className={`h-3 w-3 rounded-full shrink-0 ${DOT[d.tone]}`} />
          <div className="min-w-0 flex-1">
            <div className="font-medium truncate">
              {i.vendor} <span className="text-neutral-400 font-normal">· {money(i.amount, i.currency)}</span>
            </div>
            <div className={`text-[15px] truncate ${d.tone === "red" ? "text-red-700" : "text-neutral-500"}`}>{d.what}: {d.line}</div>
          </div>
        </summary>
        <div className="px-4 pb-4 pl-10 text-[15px] text-neutral-600 space-y-1">
          <div>Arrived {when(i.receivedAt)}{i.source === "xero" ? " in Xero" : " by email"}.</div>
          {i.billTo && <div>Addressed to: {i.billTo}</div>}
          {i.invoiceNumber && <div>Invoice number: {i.invoiceNumber}</div>}
          {i.entityReason && <div className="text-neutral-400">Why {i.entity}: {i.entityReason}</div>}
          {i.quote && <blockquote className="border-l-2 border-neutral-200 pl-3">“{i.quote}”</blockquote>}
          {i.sourceLink && <a href={i.sourceLink} target="_blank" className="underline hover:text-orange-600">open email</a>}
        </div>
      </details>
    </li>
  );

  return (
    <div className="space-y-7">
      <h1 className="text-2xl font-bold">Bill Status</h1>
      {rows.length === 0 && <p className="text-neutral-500 py-10 text-center">No bills in the last three weeks.</p>}
      {open.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">To pay</h2>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">{open.map((r) => <Row key={r.i.id} {...r} />)}</ul>
        </section>
      )}
      {done.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">Paid</h2>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">{done.map((r) => <Row key={r.i.id} {...r} />)}</ul>
        </section>
      )}
    </div>
  );
}
