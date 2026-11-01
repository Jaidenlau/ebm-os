import { pendingByEmail } from "@/jobs/scan-inbox";
import { confirmAction, rejectAction, scanNowAction, confirmEmailAction, rejectEmailAction } from "./actions";
import { fmtWhen, zoneShort, KIND_LABEL } from "@/lib/format";

export const dynamic = "force-dynamic";

function cleanFrom(from: string) {
  return from.replace(/<.*>/, "").replace(/"/g, "").trim() || from;
}

export default async function InboxPage() {
  const groups = await pendingByEmail();
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">To confirm</h1>
          <p className="text-sm text-neutral-500">{total ? `${total} dates found in your email.` : "Dates found in your email show up here."} Nothing goes in your calendar until you say so.</p>
        </div>
        <form action={scanNowAction}>
          <button className="text-sm rounded-lg border border-neutral-300 bg-white px-3 py-1.5 hover:border-orange-500 whitespace-nowrap">Check mail now</button>
        </form>
      </div>

      {groups.length === 0 && (
        <div className="rounded-2xl border border-dashed border-neutral-300 p-10 text-center text-neutral-500">Nothing waiting. You are up to date.</div>
      )}

      {groups.map((g) => (
        <section key={g.emailId} className="rounded-2xl bg-white border border-neutral-200 shadow-sm overflow-hidden">
          <header className="flex items-center justify-between gap-3 px-4 py-3 bg-neutral-50 border-b border-neutral-200">
            <div className="min-w-0">
              <div className="font-medium truncate">{g.subject}</div>
              <div className="text-xs text-neutral-500 truncate">
                {cleanFrom(g.from)}
                {g.receivedAt && ` · ${g.receivedAt.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`} · {g.items.length} {g.items.length === 1 ? "date" : "dates"} ·{" "}
                <a href={g.items[0].sourceLink} target="_blank" className="underline hover:text-orange-600">open email</a>
              </div>
            </div>
            {g.items.length > 1 && (
              <div className="flex gap-2 shrink-0">
                <form action={confirmEmailAction}>
                  <input type="hidden" name="emailId" value={g.emailId} />
                  <button className="rounded-lg bg-neutral-900 text-white px-3 py-1.5 text-sm font-medium hover:bg-orange-600">Add all {g.items.length}</button>
                </form>
                <form action={rejectEmailAction}>
                  <input type="hidden" name="emailId" value={g.emailId} />
                  <button className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100">Skip all</button>
                </form>
              </div>
            )}
          </header>
          <ul className="divide-y divide-neutral-100">
            {g.items.map((it) => (
              <li key={it.id} className="p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="rounded-full bg-orange-50 text-orange-700 px-2 py-0.5 font-medium">{KIND_LABEL[it.kind] ?? it.kind}</span>
                      {it.confidence < 80 && <span className="rounded-full bg-amber-50 text-amber-700 px-2 py-0.5">Check this one</span>}
                    </div>
                    <h2 className="mt-1.5 font-semibold leading-snug">{it.title}</h2>
                    <p className="text-neutral-700 text-sm">
                      {fmtWhen(it.startAt, it.endAt, it.allDay, it.timezone)}
                      <span className="text-neutral-400"> · {zoneShort(it.timezone)} time</span>
                    </p>
                    {it.location && <p className="text-sm text-neutral-500">{it.location}</p>}
                    <blockquote className="mt-2 border-l-2 border-neutral-200 pl-3 text-xs text-neutral-500">
                      “{it.sourceQuote}” <span className="text-neutral-400">({it.sourceName})</span>
                    </blockquote>
                  </div>
                  <div className="flex flex-col gap-2 shrink-0">
                    <form action={confirmAction}>
                      <input type="hidden" name="id" value={it.id} />
                      <button className="w-20 rounded-lg bg-neutral-900 text-white py-1.5 text-sm font-medium hover:bg-orange-600">Add</button>
                    </form>
                    <form action={rejectAction}>
                      <input type="hidden" name="id" value={it.id} />
                      <button className="w-20 rounded-lg border border-neutral-300 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100">Skip</button>
                    </form>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
