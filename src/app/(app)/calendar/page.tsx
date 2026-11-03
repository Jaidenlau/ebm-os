import { requireSession } from "@/lib/session";
import { env } from "@/lib/env";
import { currentWhereabouts } from "@/jobs/location";
import Calendar from "../Calendar";
import Where from "./Where";

export const dynamic = "force-dynamic";

// His calendar, like Google shows it, with everything EBM OS found already in it, in his local time.
export default async function CalendarPage() {
  await requireSession();
  const w = await currentWhereabouts().catch(() => null);
  const since = w && w.source === "flight" ? new Intl.DateTimeFormat("en-GB", { timeZone: w.zone, weekday: "short", day: "numeric", month: "short" }).format(new Date(w.since)) : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-bold">Calendar</h1>
        <Where place={w?.place ?? env.timezone} zone={env.timezone} note={w?.source === "flight" ? (w.basis === "departs" ? `you fly out of ${w.code} on ${since}` : `you landed ${w.code ? `at ${w.code} ` : ""}on ${since}`) : w?.source === "manual" ? "you picked this" : "your base"} manual={w?.source === "manual"} />
      </div>
      <Calendar timezone={env.timezone} />
    </div>
  );
}
