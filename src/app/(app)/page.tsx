import { requireSession } from "@/lib/session";
import { addedByEmail } from "@/jobs/views";
import { removeItemAction, removeEmailAction, checkNowAction } from "./actions";
import { fmtWhen } from "@/lib/format";

export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = { added: "", duplicate: "already in your calendar", new: "adding…", failed: "couldn't add" };

export default async function AddedPage() {
  await requireSession(); // every page checks the signed session itself, not only the layout
  const groups = await addedByEmail(14);
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-3xl font-bold">Added to your calendar</h1>
        <form action={checkNowAction}>
          <button className="text-base text-neutral-500 hover:text-orange-600">Check mail</button>
        </form>
      </div>

      {groups.length === 0 && <p className="text-neutral-500 py-10 text-center">Nothing from the last two weeks yet.</p>}

      {groups.map((g) => (
        <section key={g.emailId}>
          <div className="flex items-center justify-between gap-3 mb-2 text-base">
            <div className="min-w-0 truncate">
              <span className="font-medium">{g.subject}</span>
              <span className="text-neutral-400"> · {g.from}</span>
            </div>
            <form action={removeEmailAction}>
              <input type="hidden" name="emailId" value={g.emailId} />
              <button className="text-neutral-400 hover:text-red-600 shrink-0">Remove all</button>
            </form>
          </div>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
            {g.items.map((it) => (
              <li key={it.id}>
                <details>
                  <summary className="flex items-center gap-3 px-4 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                    <span className={`h-2 w-2 rounded-full shrink-0 ${it.confidence < 80 ? "bg-amber-400" : "bg-transparent"}`} />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{it.title}</div>
                      <div className="text-base text-neutral-500">
                        {fmtWhen(it.startAt, it.endAt, it.allDay, it.timezone)}
                        {STATUS[it.status] ? <span className="text-neutral-400"> · {STATUS[it.status]}</span> : null}
                      </div>
                    </div>
                  </summary>
                  <div className="px-4 pb-4 pl-9 text-base text-neutral-600 space-y-2">
                    <blockquote className="border-l-2 border-neutral-200 pl-3">
                      “{it.sourceQuote}”
                      <div className="mt-1 text-base text-neutral-400">
                        {it.sourceName} ·{" "}
                        <a href={it.sourceLink} target="_blank" className="underline hover:text-orange-600">open email</a>
                      </div>
                    </blockquote>
                    {it.confidence < 80 && <div className="text-base text-amber-700">Worth a second look: part of the date or time wasn't stated directly.</div>}
                    <form action={removeItemAction}>
                      <input type="hidden" name="id" value={it.id} />
                      <button className="text-neutral-400 hover:text-red-600">Remove from calendar</button>
                    </form>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
