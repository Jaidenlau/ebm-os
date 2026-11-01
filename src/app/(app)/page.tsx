import { pendingByEmail } from "@/jobs/scan-inbox";
import { confirmAction, rejectAction, scanNowAction, confirmEmailAction, rejectEmailAction } from "./actions";
import { fmtWhen, zoneShort } from "@/lib/format";

export const dynamic = "force-dynamic";

function cleanFrom(from: string) {
  return from.replace(/<.*>/, "").replace(/"/g, "").trim() || from;
}

export default async function InboxPage() {
  const groups = await pendingByEmail();
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">To confirm{total ? ` (${total})` : ""}</h1>
        <form action={scanNowAction}>
          <button className="text-sm text-neutral-500 hover:text-orange-600">Check mail</button>
        </form>
      </div>

      {groups.length === 0 && <p className="text-neutral-500 py-10 text-center">Nothing waiting.</p>}

      {groups.map((g) => (
        <section key={g.emailId}>
          <div className="flex items-center justify-between gap-3 mb-2">
            <div className="min-w-0 text-sm">
              <span className="font-medium">{g.subject}</span>
              <span className="text-neutral-400"> · {cleanFrom(g.from)}</span>
            </div>
            {g.items.length > 1 && (
              <div className="flex gap-3 shrink-0 text-sm">
                <form action={confirmEmailAction}>
                  <input type="hidden" name="emailId" value={g.emailId} />
                  <button className="font-medium text-orange-600 hover:underline">Add all</button>
                </form>
                <form action={rejectEmailAction}>
                  <input type="hidden" name="emailId" value={g.emailId} />
                  <button className="text-neutral-400 hover:underline">Skip all</button>
                </form>
              </div>
            )}
          </div>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
            {g.items.map((it) => (
              <li key={it.id} className="flex items-start">
                <details className="group min-w-0 flex-1">
                  <summary className="flex items-center gap-3 px-4 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                    <span className={`h-2 w-2 rounded-full shrink-0 ${it.confidence < 80 ? "bg-amber-400" : "bg-transparent"}`} />
                    <div className="min-w-0">
                      <div className="font-medium truncate">{it.title}</div>
                      <div className="text-sm text-neutral-500">{fmtWhen(it.startAt, it.endAt, it.allDay, it.timezone)}</div>
                    </div>
                  </summary>
                  <div className="px-4 pb-4 pl-9 text-sm text-neutral-600 space-y-2">
                    <div className="text-neutral-400">{zoneShort(it.timezone)} time{it.location ? ` · ${it.location}` : ""}</div>
                    <blockquote className="border-l-2 border-neutral-200 pl-3">
                      “{it.sourceQuote}”
                      <div className="mt-1 text-xs text-neutral-400">
                        {it.sourceName} ·{" "}
                        <a href={it.sourceLink} target="_blank" className="underline hover:text-orange-600">open email</a>
                      </div>
                    </blockquote>
                    {it.confidence < 80 && <div className="text-xs text-amber-700">Worth a second look: the date or time was partly inferred.</div>}
                    <form action={rejectAction}>
                      <input type="hidden" name="id" value={it.id} />
                      <button className="text-neutral-400 hover:underline">Skip this one</button>
                    </form>
                  </div>
                </details>
                <form action={confirmAction} className="px-4 py-3 shrink-0">
                  <input type="hidden" name="id" value={it.id} />
                  <button className="rounded-lg bg-neutral-900 text-white px-4 py-1.5 text-sm font-medium hover:bg-orange-600">Add</button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
