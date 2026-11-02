import { requireSession } from "@/lib/session";
import { buildBrief, briefLines } from "@/jobs/brief";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

const dfmt = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, weekday: "long", day: "numeric", month: "long" }).format(d);

export default async function BriefPage() {
  await requireSession();
  const b = await buildBrief();
  const lines = briefLines(b);
  return (
    <div className="space-y-5 max-w-3xl">
      <h1 className="text-2xl font-bold">Brief for {dfmt(b.date)}</h1>
      <p className="text-neutral-500">This is the email you get at 7 every morning.</p>
      <div className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
        {lines.map((l) => (
          <div key={l.label} className="px-5 py-4 md:flex md:gap-6">
            <div className="md:w-40 shrink-0 font-semibold text-neutral-500">{l.label}</div>
            <div className="leading-relaxed">{l.text}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
