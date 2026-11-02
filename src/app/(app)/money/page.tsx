import { requireSession } from "@/lib/session";
import { recentInvoices } from "@/jobs/invoices";

export const dynamic = "force-dynamic";

const money = (n: number | null, c: string | null) => (n == null ? "amount unclear" : `${c ?? ""} ${n.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`.trim());
const day = (ymd: string | null) => (ymd ? new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z")) : null);
const XERO: Record<string, string> = { in_xero: "in Xero", not_in_xero: "not in Xero yet", new: "", paid: "paid" };

export default async function MoneyPage() {
  await requireSession(); // every page checks the signed session itself, not only the layout
  const list = (await recentInvoices(14)).filter((i) => i.kind !== "quote").reverse();
  return (
    <div className="space-y-5">
      <h1 className="text-3xl font-bold">Bill Status</h1>
      {list.length === 0 && <p className="text-neutral-500 py-10 text-center">No bills in the last two weeks.</p>}
      <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
        {list.map((i) => (
          <li key={i.id}>
            <details>
              <summary className="flex items-center gap-3 px-4 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                <span className={`h-2 w-2 rounded-full shrink-0 ${i.finalNotice || i.status === "not_in_xero" ? "bg-red-500" : !i.verified ? "bg-amber-400" : "bg-transparent"}`} />
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">{i.vendor}</div>
                  <div className="text-base text-neutral-500">
                    {i.kind === "receipt" ? "Paid " : ""}{money(i.amount, i.currency)}
                    {i.dueDate && i.kind !== "receipt" ? ` · due ${day(i.dueDate)}` : ""}
                    {XERO[i.status] ? ` · ${XERO[i.status]}` : ""}
                  </div>
                </div>
              </summary>
              <div className="px-4 pb-4 pl-9 text-base text-neutral-600 space-y-1">
                {i.entity && <div>For: {i.entity}{i.entityReason ? <span className="text-neutral-400"> ({i.entityReason})</span> : null}</div>}
                {i.billTo && <div>Addressed to: {i.billTo}</div>}
                {i.invoiceNumber && <div>Number: {i.invoiceNumber}</div>}
                {i.quote && <blockquote className="border-l-2 border-neutral-200 pl-3">“{i.quote}”</blockquote>}
                {!i.verified && i.source === "email" && <div className="text-base text-amber-700">Amount not confirmed word for word. Check the original.</div>}
                {i.sourceLink && <a href={i.sourceLink} target="_blank" className="underline hover:text-orange-600">open email</a>}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}
