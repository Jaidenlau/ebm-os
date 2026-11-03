import { requireSession } from "@/lib/session";
import { env } from "@/lib/env";
import { ymdInZone } from "@/lib/verify";
import { gmailLink } from "@/connectors/google";
import { listConnections } from "@/connectors/vault";
import { scannedMailboxes } from "@/jobs/ingest";
import { asksForPage, staffList, nameOf, daysSince, type AskRow } from "@/jobs/asks";
import { chaseText, whatsappLink, gmailComposeLink, type ChaseItem } from "@/lib/chase";
import { partName, lc } from "@/lib/fleet";
import Waiting, { type AskItem, type PersonBlock, type Row, type Tone } from "./Waiting";

export const dynamic = "force-dynamic";

const day = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, weekday: "short", day: "numeric", month: "short" }).format(d);
const short = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, day: "numeric", month: "short" }).format(d);
const dayYmd = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const shortYmd = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const RANK: Record<Tone, number> = { red: 0, amber: 1, green: 2, none: 3, grey: 4 };

type Staff = Awaited<ReturnType<typeof staffList>>;

function item(a: AskRow, today: string, now: Date, staff: Staff): AskItem {
  const status = a.status as AskItem["status"];
  const open = status === "waiting";
  const isPart = a.meta?.kind === "expiry";
  const expired = isPart && a.meta!.kind === "expiry" && a.meta!.expiry < today;
  const overdue = open && ((!!a.dueDate && a.dueDate < today) || expired);
  const dueText = !a.dueDate ? null : isPart ? (expired ? `expired ${shortYmd((a.meta as { expiry: string }).expiry)}` : `expires ${dayYmd(a.dueDate)}`) : overdue ? `was due ${dayYmd(a.dueDate)}` : a.dueDate === today ? "due today" : `due ${dayYmd(a.dueDate)}`;
  const waitedFrom = a.lastChasedAt ?? a.askedAt;
  const waited = daysSince(waitedFrom, now);
  const replyName = a.replyFrom === "sheet" ? "The sheet" : a.replyFrom ? nameOf(a.replyFrom, staff) : null;
  const snippet = a.replySnippet ? a.replySnippet.slice(0, 90) + (a.replySnippet.length > 90 ? "…" : "") : "";

  let tone: Tone = "none";
  if (status === "done" || status === "dropped") tone = "grey";
  else if (status === "replied") tone = "green";
  else if (overdue) tone = "red";
  else if (a.dueDate && a.dueDate <= ymdInZone(new Date(now.getTime() + 3 * 86_400_000), env.timezone)) tone = "amber";
  else if (waited >= 5 || a.chaseCount >= 2) tone = "amber";

  const parts: string[] = [];
  if (status === "replied") parts.push(`${replyName ?? "They"} answered ${day(a.repliedAt!)}${snippet ? `: “${snippet}”` : ""}`);
  else if (status === "done") parts.push(a.replyFrom === "sheet" ? `Renewed: ${a.replySnippet ?? ""}` : `Done ${day(a.closedAt ?? now)}`);
  else {
    if (dueText) parts.push(dueText);
    parts.push(a.chaseCount ? `chased ${a.chaseCount}×, last ${short(a.lastChasedAt!)}` : `asked ${short(a.askedAt)}`);
    parts.push(waited === 0 ? "today" : `no answer for ${plural(waited, "day")}`);
  }

  const stand: string[] = [];
  if (status === "replied") {
    stand.push(`${replyName ?? "They"} answered on ${day(a.repliedAt!)}.`, "Read the answer. If it settles it, press Done. If not, press Still waiting and it goes back on the list.");
  } else if (status === "waiting") {
    if (isPart) stand.push(`${expired ? "This part has expired, so the car can't race until it's renewed." : "This part expires soon."} When the vehicle data sheet shows the new date, this closes by itself.`);
    else stand.push(waited === 0 ? "Asked today." : `No answer by email for ${plural(waited, "day")}.`);
    if (a.chaseCount) stand.push(`You've chased ${a.chaseCount === 1 ? "once" : `${a.chaseCount} times`}, last on ${day(a.lastChasedAt!)}.`);
    if (!isPart && a.dueDate) stand.push(overdue ? `You wanted it by ${dayYmd(a.dueDate)}.` : `You want it by ${dayYmd(a.dueDate)}.`);
    if (a.source === "manual") stand.push("You added this by hand, so EBM OS can't see their answer. Press Done when it's sorted.");
    else if (!isPart) stand.push("If they answered by phone or WhatsApp, press Done.");
  } else stand.push(`Closed on ${day(a.closedAt ?? now)}.`);

  return {
    id: a.id,
    what: isPart && a.meta?.kind === "expiry" ? `${a.meta.tab}: renew ${lc(partName(a.meta.part))}` : a.what,
    quote: a.quote?.replace(/\s+/g, " ") ?? null,
    fromForward: a.fromForward,
    subject: a.subject,
    asked: day(a.askedAt),
    status,
    tone,
    line: parts.join(" · "),
    stand: stand.join(" "),
    reply: status !== "waiting" && a.replySnippet && a.replyFrom !== "sheet" ? `${replyName ?? "They"}: “${a.replySnippet}”` : null,
    emailLink: a.emailId ? gmailLink(a.emailId) : null,
    replyLink: a.replyEmailId ? gmailLink(a.replyEmailId) : null,
    also: (a.people ?? []).filter((p) => p !== a.person).map((p) => nameOf(p, staff)),
    manual: a.source === "manual",
    part: isPart,
  };
}

function rowsFor(items: { a: AskRow; it: AskItem }[]): Row[] {
  // Car parts show as one line; so do three or more things from one email (a task list).
  const groups = new Map<string, { a: AskRow; it: AskItem }[]>();
  const keyOf = (x: { a: AskRow }) => (x.a.source === "expiry" ? "expiry" : x.a.emailId ? `email:${x.a.emailId}` : null);
  for (const x of items) { const k = keyOf(x); if (k) groups.set(k, [...(groups.get(k) ?? []), x]); }
  const rows: Row[] = [];
  const done = new Set<string>();
  for (const x of items) {
    const k = keyOf(x);
    const g = k ? groups.get(k)! : [];
    if (k && (k === "expiry" ? g.length >= 2 : g.length >= 3)) {
      if (done.has(k)) continue;
      done.add(k);
      const list = g.map((y) => y.it).sort((p, q) => RANK[p.tone] - RANK[q.tone]);
      const tone = list[0].tone;
      const open = list.filter((i) => i.status === "waiting").length;
      const due = g.map((y) => y.a.dueDate).filter((d): d is string => !!d).sort()[0];
      rows.push({
        key: k,
        kind: "group",
        subject: k === "expiry" ? "Car parts to renew" : x.a.subject ?? "(no subject)",
        items: list,
        tone,
        line: k === "expiry" ? `${list.filter((i) => i.tone === "red").length} expired, ${open - list.filter((i) => i.tone === "red").length} expiring soon · closes itself when the sheet is updated` : [`${list.length} things, asked ${list[0].asked}`, open ? `${open} with no answer` : "answered", tone === "red" && due ? `was due ${dayYmd(due)}` : due ? `due ${dayYmd(due)}` : ""].filter(Boolean).join(" · "),
        emailLink: k === "expiry" ? null : list[0].emailLink,
      });
    } else rows.push({ key: x.it.id, kind: "one", item: x.it });
  }
  const tone = (r: Row) => (r.kind === "one" ? r.item.tone : r.tone);
  return rows.sort((p, q) => RANK[tone(p)] - RANK[tone(q)]);
}

export default async function TeamPage() {
  await requireSession();
  const now = new Date();
  const today = ymdInZone(now, env.timezone);
  const staff = await staffList();
  const mailbox = scannedMailboxes(await listConnections("google"))[0]?.label ?? "";
  const all = (await asksForPage(now)).map((a) => ({ a, it: item(a, today, now, staff) }));

  const open = all.filter((x) => x.it.status === "waiting" || x.it.status === "replied");
  const byPerson = new Map<string, typeof open>();
  for (const x of open) byPerson.set(x.a.person, [...(byPerson.get(x.a.person) ?? []), x]);
  const people: PersonBlock[] = [...byPerson.entries()]
    .map(([email, list]) => {
      const name = nameOf(email, staff);
      const phone = staff.find((s) => s.email.toLowerCase() === email.toLowerCase())?.phone ?? null;
      const waiting = list.filter((x) => x.it.status === "waiting");
      const chaseItems: ChaseItem[] = waiting
        .sort((p, q) => RANK[p.it.tone] - RANK[q.it.tone])
        .map((x) => ({
          what: x.a.what,
          asked: short(x.a.askedAt),
          due: x.a.dueDate ? shortYmd(x.a.dueDate) : null,
          late: x.it.tone === "red",
          expiry: x.a.meta?.kind === "expiry" ? { car: x.a.meta.tab, part: partName(x.a.meta.part), expired: x.a.meta.expiry < today } : undefined,
        }));
      const text = chaseItems.length ? chaseText(name, chaseItems) : "";
      return {
        name,
        email,
        phone,
        waiting: waiting.length,
        overdue: list.filter((x) => x.it.tone === "red").length,
        answered: list.filter((x) => x.it.status === "replied").length,
        rows: rowsFor(list),
        chase: text ? { ids: waiting.map((x) => x.a.id), text, whatsapp: whatsappLink(text, phone), email: gmailComposeLink(mailbox, email, "Quick check", text) } : null,
      };
    })
    .sort((p, q) => q.overdue - p.overdue || q.waiting - p.waiting);
  const done = all.filter((x) => x.it.status === "done").reverse().map((x) => x.it);

  return (
    <div className="space-y-7">
      <div>
        <h1 className="text-2xl font-bold">Team tasks</h1>
        <p className="text-neutral-500 mt-1">What you asked each person for, and what&apos;s still open. Chase someone in one tap: it opens WhatsApp with one message listing everything they owe you.</p>
      </div>
      <Waiting people={people} done={done} staff={staff.map((s) => ({ name: s.name, email: s.email }))} />
    </div>
  );
}
