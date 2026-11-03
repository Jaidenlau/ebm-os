import { requireSession } from "@/lib/session";
import { env } from "@/lib/env";
import { gmailLink } from "@/connectors/google";
import { needsYouForPage } from "@/jobs/triage";
import Needs, { type NeedItem } from "./Needs";

export const dynamic = "force-dynamic";

const when = (d: Date, now: Date) => {
  const mins = Math.round((now.getTime() - d.getTime()) / 60_000);
  if (mins < 60) return `${Math.max(1, mins)} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, weekday: "short", day: "numeric", month: "short" }).format(d);
};
const dayYmd = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const who = (from: string) => from.replace(/<.*>/, "").replace(/"/g, "").trim() || from.replace(/[<>]/g, "");

export default async function NeedsPage() {
  await requireSession();
  const now = new Date();
  const { rows, last24h } = await needsYouForPage(now);
  const items: NeedItem[] = rows.map((r) => ({
    id: r.emailId,
    priority: r.priority as "P1" | "P2",
    status: r.status as NeedItem["status"],
    why: r.why,
    from: who(r.from),
    subject: r.subject,
    when: when(r.receivedAt, now),
    due: r.dueDate ? dayYmd(r.dueDate) : null,
    hasDue: !!r.dueDate,
    actions: r.actions,
    teamReplied: r.teamReplied,
    link: gmailLink(r.emailId),
    draft: r.draft,
  }));
  const p3 = last24h.P3 ?? 0;
  return (
    <div className="space-y-7">
      <div>
        <h1 className="text-2xl font-bold">Needs you</h1>
        <p className="text-neutral-500 mt-1">
          Only the emails that need you, with what to do next. {p3 ? `${p3} other email${p3 === 1 ? "" : "s"} in the last day didn't need you.` : ""}
        </p>
      </div>
      <Needs items={items} />
    </div>
  );
}
