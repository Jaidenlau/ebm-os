import { requireSession } from "@/lib/session";
import { env } from "@/lib/env";
import { fleetStatus } from "@/jobs/fleet";
import type { PartState } from "@/lib/fleet";
import Fleet, { type CarRow } from "./Fleet";

export const dynamic = "force-dynamic";

const ymd = (d: string, precision: string | null) =>
  precision === "year" ? `end of ${d.slice(0, 4)}` : new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...(precision === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short", year: "numeric" }) }).format(new Date(d + "T12:00:00Z"));
const ago = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

function stateText(s: PartState, when: string | null): string {
  if (s === "expired") return `expired ${when}`;
  if (s === "due30" || s === "due60" || s === "due90") return `expires ${when}`;
  if (s === "missing") return "no date in the sheet";
  if (s === "ok") return `in date until ${when}`;
  return "";
}

export default async function FleetPage() {
  await requireSession();
  const f = await fleetStatus();
  if (!f) return <div className="space-y-4"><h1 className="text-2xl font-bold">Fleet</h1><p className="text-neutral-500">The vehicle data sheet hasn&apos;t been read yet. It&apos;s read every 3 hours.</p></div>;

  const rows: CarRow[] = f.cars.map((x) => {
    const parts = x.parts.map((p) => ({ name: p.name, when: p.expiry ? ymd(p.expiry, p.precision) : null, state: p.state, text: stateText(p.state, p.expiry ? ymd(p.expiry, p.precision) : null), info: !p.required }));
    const bad = parts.filter((p) => ["expired", "due30", "due60"].includes(p.state));
    const line = x.car.empty
      ? "Nothing filled in for this car yet"
      : bad.length
        ? bad.slice(0, 3).map((p) => `${p.name} ${p.text}`).join(" · ") + (bad.length > 3 ? ` · and ${bad.length - 3} more` : "")
        : parts.some((p) => p.state === "missing")
          ? `Everything with a date is fine; ${parts.filter((p) => p.state === "missing").length} date(s) missing`
          : `Everything in date${parts.filter((p) => p.state === "ok").length ? `; next expiry ${parts.filter((p) => p.state === "ok" || p.state === "due90").map((p) => p.when).filter(Boolean)[0] ?? ""}` : ""}`;
    return {
      tab: x.car.tab,
      what: [x.car.brand.replace("Dr. Ing. h.c. F. Porsche AG", "Porsche"), x.car.model].filter(Boolean).join(" "),
      fin: x.car.fin,
      startNo: x.car.startNo.replace(/^#+/, "#"),
      lastEdit: x.car.lastEdit,
      state: x.state,
      line,
      parts,
    };
  });
  const cantRace = rows.filter((r) => r.state === "expired").length;
  const soon = rows.filter((r) => r.state === "due30" || r.state === "due60").length;

  return (
    <div className="space-y-7">
      <div>
        <h1 className="text-2xl font-bold">Fleet</h1>
        <p className="text-neutral-500 mt-1">
          Safety parts and their expiry dates, read from “{f.snap.sheetName}”{f.snap.modifiedBy ? `, last changed by ${f.snap.modifiedBy}` : ""} {ago(f.snap.modifiedTime)}. A car with an expired part can&apos;t race.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {cantRace > 0 && <span className="rounded-full px-4 py-2 font-semibold border border-red-300 bg-red-50 text-red-700">{cantRace} car{cantRace > 1 ? "s" : ""} with expired parts</span>}
        {soon > 0 && <span className="rounded-full px-4 py-2 font-semibold border border-amber-300 bg-amber-50 text-amber-800">{soon} with parts expiring in 60 days</span>}
        {cantRace + soon === 0 && <span className="rounded-full px-4 py-2 font-semibold border border-neutral-200 bg-white">Every car is in date for the next 60 days</span>}
      </div>
      <Fleet rows={rows} problems={f.problems} sheetUrl={`https://docs.google.com/spreadsheets/d/${f.snap.sheetId}/edit`} />
    </div>
  );
}
