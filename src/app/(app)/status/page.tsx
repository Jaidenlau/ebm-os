import { listConnections } from "@/connectors/vault";
import { recentActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

const NAME: Record<string, string> = { google: "Google", xero: "Xero", hhdm: "HH Data Management" };

export default async function StatusPage() {
  const conns = await listConnections();
  const acts = await recentActivity(25);
  return (
    <div className="space-y-8">
      <section>
        <h1 className="text-2xl font-semibold">Connections</h1>
        <ul className="mt-3 divide-y divide-neutral-200 rounded-2xl bg-white border border-neutral-200">
          {conns.map((c) => (
            <li key={c.id} className="flex items-center justify-between p-4">
              <div>
                <div className="text-xs text-neutral-500">{NAME[c.provider] ?? c.provider}</div>
                <div className="font-medium">{c.label}</div>
                {c.lastError && <div className="text-sm text-red-600">{c.lastError}</div>}
              </div>
              <div className="text-sm text-right">
                <span className={`inline-block h-2.5 w-2.5 rounded-full mr-2 ${c.lastError ? "bg-red-500" : c.lastOkAt ? "bg-green-500" : "bg-neutral-300"}`} />
                {c.lastOkAt ? `OK ${c.lastOkAt.toLocaleString("en-GB")}` : "Not checked yet"}
              </div>
            </li>
          ))}
          {conns.length === 0 && <li className="p-4 text-neutral-500">Nothing connected yet.</li>}
        </ul>
      </section>
      <section>
        <h2 className="text-lg font-semibold">Recent activity</h2>
        <ul className="mt-3 space-y-1 text-sm">
          {acts.map((a) => (
            <li key={a.id} className="flex gap-3 text-neutral-600">
              <span className="w-36 shrink-0 text-neutral-400">{a.at.toLocaleString("en-GB")}</span>
              <span className="font-mono text-xs text-neutral-500 w-28 shrink-0">{a.action}</span>
              <span className="truncate">{String((a.detail as { title?: string; subject?: string }).title ?? (a.detail as { subject?: string }).subject ?? "")}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
