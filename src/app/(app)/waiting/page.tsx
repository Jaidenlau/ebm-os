import { requireSession } from "@/lib/session";
import { env } from "@/lib/env";
import { ymdInZone } from "@/lib/verify";
import { gmailLink } from "@/connectors/google";
import { asksForPage, staffList, nameOf, daysSince, type AskRow } from "@/jobs/asks";
import Waiting, { type AskItem, type PersonBlock, type Row, type Tone } from "./Waiting";

export const dynamic = "force-dynamic";

const day = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, weekday: "short", day: "numeric", month: "short" }).format(d);
const dayYmd = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const RANK: Record<Tone, number> = { red: 0, amber: 1, green: 2, none: 3, grey: 4 };

function item(a: AskRow, today: string, now: Date, staff: Awaited<ReturnType<typeof staffList>>): AskItem {
  const status = a.status as AskItem["status"];
  const open = status === "waiting";
  const overdue = open && !!a.dueDate && a.dueDate < today;
  const dueText = !a.dueDate ? null : overdue ? `was due ${dayYmd(a.dueDate)}` : a.dueDate === today ? "due today" : `due ${dayYmd(a.dueDate)}`;
  const waitedFrom = a.lastChasedAt ?? a.askedAt;
  const waited = daysSince(waitedFrom, now);
  const replyName = a.replyFrom ? nameOf(a.replyFrom, staff) : null;
  const snippet = a.replySnippet ? a.replySnippet.slice(0, 90) + (a.replySnippet.length > 90 ? "…" : "") : "";

  let tone: Tone = "none";
  if (status === "done" || status === "dropped") tone = "grey";
  else if (status === "replied") tone = "green";
  else if (overdue) tone = "red";
  else if (a.dueDate === today || waited >= 5) tone = "amber";

  const parts: string[] = [];
  if (status === "replied") parts.push(`${replyName ?? "They"} answered ${day(a.repliedAt!)}${snippet ? `: “${snippet}”` : ""}`);
  else if (status === "done") parts.push(`Done ${day(a.closedAt ?? now)}`);
  else {
    parts.push(`${a.chaseCount ? "Asked again" : "Asked"} ${day(waitedFrom)}`);
    parts.push(waited === 0 ? "today" : `no answer for ${plural(waited, "day")}`);
    if (dueText) parts.push(dueText);
  }

  const stand: string[] = [];
  if (status === "replied") {
    stand.push(`${replyName ?? "They"} answered on ${day(a.repliedAt!)}.`);
    stand.push("Read the answer. If it settles it, press Done. If not, press Still waiting and it goes back on the list.");
  } else if (status === "waiting") {
    stand.push(waited === 0 ? "Asked today." : `No answer by email for ${plural(waited, "day")}.`);
    if (a.repliedAt) stand.push(`${replyName ?? "They"} answered on ${day(a.repliedAt)}, but you asked again after that.`);
    if (a.chaseCount) stand.push(`You've asked ${a.chaseCount + 1} times.`);
    if (dueText) stand.push(overdue ? `You wanted it by ${dayYmd(a.dueDate!)}.` : `You want it by ${dayYmd(a.dueDate!)}.`);
    if (a.source === "manual") stand.push("You added this by hand, so EBM OS can't see their answer. Press Done when it's sorted.");
    else stand.push(a.fromForward ? "If they dealt with it without emailing you back, press Done." : "If they answered by phone or WhatsApp, press Done.");
  } else stand.push(`Closed on ${day(a.closedAt ?? now)}.`);

  return {
    id: a.id,
    what: a.what,
    quote: a.quote?.replace(/\s+/g, " ") ?? null,
    fromForward: a.fromForward,
    subject: a.subject,
    asked: day(a.askedAt),
    status,
    tone,
    line: parts.join(" · "),
    stand: stand.join(" "),
    reply: status !== "waiting" && a.replySnippet ? `${replyName ?? "They"}: “${a.replySnippet}”` : null,
    emailLink: a.emailId ? gmailLink(a.emailId) : null,
    replyLink: a.replyEmailId ? gmailLink(a.replyEmailId) : null,
    also: (a.people ?? []).filter((p) => p !== a.person).map((p) => nameOf(p, staff)),
    manual: a.source === "manual",
  };
}

function rowsFor(items: { a: AskRow; it: AskItem }[]): Row[] {
  // Three or more things from one email (a task list) show as one line.
  const byEmail = new Map<string, { a: AskRow; it: AskItem }[]>();
  for (const x of items) if (x.a.emailId) byEmail.set(x.a.emailId, [...(byEmail.get(x.a.emailId) ?? []), x]);
  const rows: Row[] = [];
  const grouped = new Set<string>();
  for (const x of items) {
    const g = x.a.emailId ? byEmail.get(x.a.emailId)! : [];
    if (g.length >= 3) {
      if (grouped.has(x.a.emailId!)) continue;
      grouped.add(x.a.emailId!);
      const list = g.map((y) => y.it);
      const tone = list.map((i) => i.tone).sort((p, q) => RANK[p] - RANK[q])[0];
      const open = list.filter((i) => i.status === "waiting").length;
      const answered = list.filter((i) => i.status === "replied").length;
      const due = g.map((y) => y.a.dueDate).filter((d): d is string => !!d).sort()[0];
      rows.push({
        key: `g:${x.a.emailId}`,
        kind: "group",
        subject: x.a.subject ?? "(no subject)",
        items: list,
        tone,
        line: [`${list.length} things, asked ${list[0].asked}`, open ? `${open} with no answer` : answered ? "answered" : "", tone === "red" && due ? `was due ${dayYmd(due)}` : due ? `due ${dayYmd(due)}` : ""].filter(Boolean).join(" · "),
        emailLink: list[0].emailLink,
      });
    } else rows.push({ key: x.it.id, kind: "one", item: x.it });
  }
  const tone = (r: Row) => (r.kind === "one" ? r.item.tone : r.tone);
  return rows.sort((p, q) => RANK[tone(p)] - RANK[tone(q)]);
}

export default async function WaitingPage() {
  await requireSession();
  const now = new Date();
  const today = ymdInZone(now, env.timezone);
  const staff = await staffList();
  const all = (await asksForPage(now)).map((a) => ({ a, it: item(a, today, now, staff) }));

  const open = all.filter((x) => x.it.status === "waiting" || x.it.status === "replied");
  const byPerson = new Map<string, typeof open>();
  for (const x of open) byPerson.set(x.a.person, [...(byPerson.get(x.a.person) ?? []), x]);
  const people: PersonBlock[] = [...byPerson.entries()]
    .map(([email, list]) => ({
      name: nameOf(email, staff),
      email,
      waiting: list.filter((x) => x.it.status === "waiting").length,
      overdue: list.filter((x) => x.it.tone === "red").length,
      answered: list.filter((x) => x.it.status === "replied").length,
      rows: rowsFor(list),
    }))
    .sort((p, q) => q.overdue - p.overdue || q.waiting - p.waiting);
  const done = all.filter((x) => x.it.status === "done").reverse().map((x) => x.it);

  return (
    <div className="space-y-7">
      <div>
        <h1 className="text-2xl font-bold">Waiting on</h1>
        <p className="text-neutral-500 mt-1">What you asked the team for by email, and who hasn&apos;t come back to you.</p>
      </div>
      <Waiting people={people} done={done} staff={staff.map((s) => ({ name: s.name, email: s.email }))} />
    </div>
  );
}
