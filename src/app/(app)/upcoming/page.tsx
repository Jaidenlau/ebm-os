import { requireSession } from "@/lib/session";
import { upcoming, type Upcoming } from "@/jobs/views";
import { removeItemAction, checkNowAction } from "../actions";
import { fmtWhen, KIND_LABEL } from "@/lib/format";

export const dynamic = "force-dynamic";

// The first page: what's coming up, soonest first. Red = today or a deadline within 3 days.
// Amber = this week. Everything else just waits its turn further down.

const DAY = (d: number) => (d <= 0 ? "Today" : d === 1 ? "Tomorrow" : `In ${d} days`);
const BADGE: Record<Upcoming["urgency"], string> = {
  now: "bg-red-600 text-white",
  soon: "bg-amber-400 text-neutral-900",
  later: "bg-neutral-100 text-neutral-600",
};

function Row({ it }: { it: Upcoming }) {
  return (
    <li>
      <details>
        <summary className="flex items-center gap-3 px-4 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
          <span className={`shrink-0 rounded-md px-2 py-0.5 text-sm font-semibold w-24 text-center ${BADGE[it.urgency]}`}>{DAY(it.daysAway)}</span>
          <div className="min-w-0 flex-1">
            <div className="font-medium truncate">
              {it.confidence < 80 ? <span className="text-amber-700">(check) </span> : null}
              {it.title}
            </div>
            <div className="text-[15px] text-neutral-500 truncate">
              {fmtWhen(it.startAt, it.endAt, it.allDay, it.timezone)} · {KIND_LABEL[it.kind] ?? it.kind}
              {it.status === "duplicate" ? " · already in your own calendar" : it.status === "failed" ? " · couldn't add" : ""}
            </div>
          </div>
        </summary>
        <div className="px-4 pb-4 pl-[7.75rem] text-[15px] text-neutral-600 space-y-2">
          <div>
            From: <span className="font-medium">{it.emailSubject}</span>
            {it.emailFrom ? <span className="text-neutral-400"> · {it.emailFrom}</span> : null}
          </div>
          <blockquote className="border-l-2 border-neutral-200 pl-3">
            “{it.sourceQuote}”
            <div className="mt-1 text-neutral-400">
              {it.sourceName} · <a href={it.sourceLink} target="_blank" className="underline hover:text-orange-600">open email</a>
            </div>
          </blockquote>
          {it.confidence < 80 && <div className="text-amber-700">Worth a second look: part of the date or time wasn't stated directly.</div>}
          <form action={removeItemAction}>
            <input type="hidden" name="id" value={it.id} />
            <button className="text-neutral-400 hover:text-red-600">Remove from calendar</button>
          </form>
        </div>
      </details>
    </li>
  );
}

export default async function HomePage() {
  await requireSession();
  const all = await upcoming();
  const sections: { title: string; items: Upcoming[] }[] = [
    { title: "Now", items: all.filter((i) => i.urgency === "now") },
    { title: "This week", items: all.filter((i) => i.urgency === "soon") },
    { title: "Later", items: all.filter((i) => i.urgency === "later") },
  ].filter((s) => s.items.length);

  return (
    <div className="space-y-7">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Coming up</h1>
        <form action={checkNowAction}>
          <button className="text-[15px] text-neutral-500 hover:text-orange-600">Check mail</button>
        </form>
      </div>
      {all.length === 0 && <p className="text-neutral-500 py-10 text-center">Nothing coming up from your email yet.</p>}
      {sections.map((s) => (
        <section key={s.title}>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">{s.title}</h2>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
            {s.items.map((it) => (
              <Row key={it.id} it={it} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
