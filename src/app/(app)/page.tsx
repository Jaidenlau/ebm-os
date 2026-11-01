import { pendingItems } from "@/jobs/scan-inbox";
import { confirmAction, rejectAction, scanNowAction } from "./actions";
import { fmtWhen, zoneShort, KIND_LABEL } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function InboxPage() {
  const items = await pendingItems();
  return (
    <div className="space-y-5">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-semibold">To confirm</h1>
          <p className="text-sm text-neutral-500">Dates found in your email. Tap Add to put one in your calendar.</p>
        </div>
        <form action={scanNowAction}>
          <button className="text-sm rounded-lg border border-neutral-300 bg-white px-3 py-1.5 hover:border-orange-500">Check mail now</button>
        </form>
      </div>

      {items.length === 0 && (
        <div className="rounded-2xl border border-dashed border-neutral-300 p-10 text-center text-neutral-500">Nothing waiting. You are up to date.</div>
      )}

      <ul className="space-y-3">
        {items.map((it) => (
          <li key={it.id} className="rounded-2xl bg-white border border-neutral-200 p-4 shadow-sm">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs">
                  <span className="rounded-full bg-orange-50 text-orange-700 px-2 py-0.5 font-medium">{KIND_LABEL[it.kind] ?? it.kind}</span>
                  {it.confidence < 80 && <span className="rounded-full bg-amber-50 text-amber-700 px-2 py-0.5">Check this one</span>}
                </div>
                <h2 className="mt-1.5 font-semibold text-lg leading-snug">{it.title}</h2>
                <p className="text-neutral-700">
                  {fmtWhen(it.startAt, it.endAt, it.allDay, it.timezone)}
                  <span className="text-neutral-400"> · {zoneShort(it.timezone)} time</span>
                </p>
                {it.location && <p className="text-sm text-neutral-500">{it.location}</p>}
                <blockquote className="mt-3 border-l-2 border-neutral-200 pl-3 text-sm text-neutral-600">
                  “{it.sourceQuote}”
                  <div className="mt-1 text-xs text-neutral-400">
                    From {it.sourceName} ·{" "}
                    <a href={it.sourceLink} target="_blank" className="underline hover:text-orange-600">
                      open email
                    </a>
                  </div>
                </blockquote>
              </div>
              <div className="flex flex-col gap-2 shrink-0">
                <form action={confirmAction}>
                  <input type="hidden" name="id" value={it.id} />
                  <button className="w-24 rounded-lg bg-neutral-900 text-white py-2 text-sm font-medium hover:bg-orange-600">Add</button>
                </form>
                <form action={rejectAction}>
                  <input type="hidden" name="id" value={it.id} />
                  <button className="w-24 rounded-lg border border-neutral-300 py-2 text-sm text-neutral-600 hover:bg-neutral-100">Skip</button>
                </form>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
