import { requireSession } from "@/lib/session";
import { listConnections } from "@/connectors/vault";
import { recentActivity } from "@/jobs/views";
import { checkHealth } from "@/jobs/watchdog";

export const dynamic = "force-dynamic";

const NAME: Record<string, string> = { google: "Google", xero: "Xero", hhdm: "HH Data Management" };
const ACTION: Record<string, (d: Record<string, unknown>) => string> = {
  "scan.email": (d) => `Read "${String(d.subject ?? "").slice(0, 60)}"${Number(d.items) ? `, ${d.items} dates` : ""}${Number(d.invoices) ? `, ${d.invoices} bills` : ""}`,
  "calendar.sync": (d) => `Calendar: ${d.added} added${Number(d.removed) ? `, ${d.removed} replaced by newer versions` : ""}`,
  "alert.sent": (d) => `Alert sent: ${String(d.subject ?? "")}`,
  "brief.sent": () => "Morning brief sent",
  "xero.poll": (d) => `Xero: ${d.added} new bills`,
  "item.remove": (d) => `Removed ${String(d.title ?? "")}`,
  "email.remove_all": (d) => `Removed ${d.count} dates from one email`,
};

export default async function StatusPage() {
  await requireSession(); // every page checks the signed session itself, not only the layout
  const health = await checkHealth();
  const conns = (await listConnections()).filter((c) => c.id !== "xero:auth");
  const acts = await recentActivity(30);
  return (
    <div className="space-y-8">
      <section>
        <h1 className="text-2xl font-bold">Status</h1>
        <div className={`mt-3 rounded-xl border px-4 py-3 ${health.ok ? "bg-white border-neutral-200" : "bg-red-50 border-red-200"}`}>
          <div className="font-medium">{health.ok ? "Everything is working" : "Something needs attention"}</div>
          <div className="text-[15px] text-neutral-500">
            {health.lastScanMinutesAgo == null ? "No email checked yet" : `Email last checked ${health.lastScanMinutesAgo} min ago`} · {health.emailsToday} emails in the last 24h
          </div>
          {health.problems.map((p) => (
            <div key={p} className="text-[15px] text-red-700 mt-1">{p}</div>
          ))}
        </div>
      </section>
      <section>
        <h2 className="text-lg font-semibold">Connections</h2>
        <ul className="mt-3 divide-y divide-neutral-200 rounded-xl bg-white border border-neutral-200">
          {conns.map((c) => (
            <li key={c.id} className="flex items-center justify-between p-4">
              <div>
                <div className="text-[15px] text-neutral-500">{NAME[c.provider] ?? c.provider}</div>
                <div className="font-medium">{c.label}</div>
                {c.lastError && <div className="text-[15px] text-red-600">{c.lastError}</div>}
              </div>
              <span className={`h-2.5 w-2.5 rounded-full ${c.lastError ? "bg-red-500" : c.lastOkAt ? "bg-green-500" : "bg-neutral-300"}`} />
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="text-lg font-semibold">Recent activity</h2>
        <ul className="mt-3 space-y-1 text-[15px]">
          {acts.map((a) => (
            <li key={a.id} className="flex gap-3 text-neutral-600">
              <span className="w-32 shrink-0 text-neutral-400">{a.at.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
              <span className="truncate">{(ACTION[a.action] ?? (() => a.action))(a.detail)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
