import { itemsByStatus } from "@/jobs/scan-inbox";
import { undoAction } from "../actions";
import { fmtWhen, zoneShort, KIND_LABEL } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function CalendarPage() {
  const items = (await itemsByStatus("confirmed")).filter((i) => i.startAt.getTime() > Date.now() - 86_400_000);
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Added to calendar</h1>
        <p className="text-sm text-neutral-500">Everything you confirmed. Undo removes it from Google Calendar too.</p>
      </div>
      {items.length === 0 && <p className="text-neutral-500">Nothing confirmed yet.</p>}
      <ul className="divide-y divide-neutral-200 rounded-2xl bg-white border border-neutral-200">
        {items.map((it) => (
          <li key={it.id} className="flex items-center justify-between gap-4 p-4">
            <div>
              <div className="text-xs text-orange-700">{KIND_LABEL[it.kind] ?? it.kind}</div>
              <div className="font-medium">{it.title}</div>
              <div className="text-sm text-neutral-600">
                {fmtWhen(it.startAt, it.endAt, it.allDay, it.timezone)} <span className="text-neutral-400">· {zoneShort(it.timezone)}</span>
              </div>
            </div>
            <form action={undoAction}>
              <input type="hidden" name="id" value={it.id} />
              <button className="text-sm text-neutral-500 hover:text-red-600">Undo</button>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}
