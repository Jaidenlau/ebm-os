import { and, eq, gte, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { env } from "@/lib/env";
import { ymdInZone, addDaysYmd } from "@/lib/verify";
import { fmtWhen, KIND_LABEL } from "@/lib/format";
import { upcoming } from "./views";
import { fleetStatus } from "./fleet";
import { staffList, nameOf } from "./asks";
import { isSale } from "./invoices";
import { listEvents } from "./events";

// "Coming up": one list across everything, most urgent first. Calendar, emails to confirm, team tasks,
// car parts, bills. Each line says what it is and links to where it can be dealt with; a tick takes it off.

export type FeedItem = {
  key: string; // tick key
  urgency: "now" | "soon" | "later";
  when: string; // "Today", "Overdue", "In 3 days"
  tag: "Calendar" | "To confirm" | "Team" | "Expiry" | "Bill";
  title: string;
  sub: string;
  href: string;
  external: boolean;
  sort: number; // days from today (negative = late)
};

const days = (ymd: string, today: string) => Math.round((Date.parse(ymd) - Date.parse(today)) / 86_400_000);
const whenText = (d: number) => (d < 0 ? "Overdue" : d === 0 ? "Today" : d === 1 ? "Tomorrow" : `In ${d} days`);
const urg = (d: number, hard = false): FeedItem["urgency"] => (d <= 0 || (hard && d <= 3) ? "now" : d <= 7 ? "soon" : "later");

export async function feed(now = new Date()): Promise<FeedItem[]> {
  const db = await getDb();
  const today = ymdInZone(now, env.timezone);
  const ticked = new Set((await db.select({ key: schema.ticks.key }).from(schema.ticks)).map((t) => t.key));
  const out: FeedItem[] = [];

  // Calendar (from email, added by hand, car part expiry dates).
  for (const i of await upcoming(60)) {
    const key = `item:${i.id}`;
    if (ticked.has(key)) continue;
    out.push({ key, urgency: i.urgency, when: whenText(i.daysAway), tag: i.source === "fleet" ? "Expiry" : "Calendar", title: i.title, sub: `${fmtWhen(i.startAt, i.endAt, i.allDay, i.timezone)} · ${i.source === "fleet" ? "vehicle data sheet" : KIND_LABEL[i.kind] ?? i.kind}`, href: i.source === "fleet" ? "/expiry" : i.sourceLink || "/calendar", external: !!i.sourceLink && i.source !== "fleet", sort: i.daysAway });
  }

  // Emails he has to decide on.
  const triage = await db.select().from(schema.emailTriage).where(and(eq(schema.emailTriage.status, "open"), inArray(schema.emailTriage.priority, ["P1", "P2"]), gte(schema.emailTriage.receivedAt, new Date(now.getTime() - 14 * 86_400_000))));
  for (const t of triage) {
    const key = `feed:confirm:${t.emailId}`;
    if (ticked.has(key)) continue;
    const d = t.dueDate ? days(t.dueDate, today) : t.priority === "P1" ? 0 : 3;
    out.push({ key, urgency: t.priority === "P1" ? "now" : urg(d, true), when: t.dueDate ? whenText(d) : t.priority === "P1" ? "Today" : "This week", tag: "To confirm", title: t.why, sub: `From ${t.from.replace(/<.*>/, "").replace(/"/g, "").trim()}`, href: "/confirm", external: false, sort: t.priority === "P1" ? Math.min(d, 0) : d });
  }

  // Team tasks that are late or due soon (car parts are covered by the Expiry line below).
  const staff = await staffList();
  const asks = (await db.select().from(schema.asks).where(eq(schema.asks.status, "waiting"))).filter((a) => a.source !== "expiry" && a.dueDate && a.dueDate <= addDaysYmd(today, 7));
  // Three or more from one email (a task list) are one line.
  const groups = new Map<string, typeof asks>();
  for (const a of asks) groups.set(`${a.person}|${a.emailId ?? a.id}`, [...(groups.get(`${a.person}|${a.emailId ?? a.id}`) ?? []), a]);
  for (const g of groups.values()) {
    const list = g.length >= 3 ? [g] : g.map((a) => [a]);
    for (const set of list) {
      const a = set[0];
      const key = set.length > 1 ? `feed:team:${a.person}:${a.emailId}` : `feed:team:${a.id}`;
      if (ticked.has(key)) continue;
      const d = Math.min(...set.map((x) => days(x.dueDate!, today)));
      const title = set.length > 1 ? `${nameOf(a.person, staff)}: ${set.length} things from “${a.subject ?? "one email"}”` : `${nameOf(a.person, staff)}: ${a.what}`;
      const chased = Math.max(...set.map((x) => x.chaseCount));
      out.push({ key, urgency: urg(d, true), when: whenText(d), tag: "Team", title, sub: chased ? `chased ${chased}×, no answer yet` : "no answer yet", href: "/team", external: false, sort: d });
    }
  }

  // Cars that can't race.
  const f = await fleetStatus(now).catch(() => null);
  if (f) {
    const cant = f.cars.filter((c) => c.state === "expired");
    const key = `feed:expiry:${today}`;
    if (cant.length && !ticked.has(key)) {
      out.push({ key, urgency: "now", when: "Now", tag: "Expiry", title: `${cant.length} car${cant.length > 1 ? "s" : ""} can't race: expired parts`, sub: cant.map((c) => c.car.tab).join(", "), href: "/expiry", external: false, sort: -1 });
    }
  }

  // Events: a car that can't race at an event in the next 60 days is "now"; an event this week is "soon".
  for (const e of await listEvents().catch(() => [])) {
    if (e.daysAway < 0 || e.daysAway > 60) continue;
    const key = `feed:event:${e.id}:${e.blocked}`;
    if (ticked.has(key)) continue;
    if (e.blocked) out.push({ key, urgency: "now", when: e.daysAway === 0 ? "Today" : `In ${e.daysAway} days`, tag: "Expiry", title: `${e.name}: ${e.blocked} car${e.blocked > 1 ? "s" : ""} can't race`, sub: e.checks.filter((c) => !c.ok).map((c) => c.tab).join(", "), href: "/events", external: false, sort: e.daysAway });
    else if (e.daysAway <= 7) out.push({ key, urgency: "soon", when: whenText(e.daysAway), tag: "Calendar", title: e.name, sub: `${e.cars.length} car${e.cars.length === 1 ? "" : "s"}, ${e.crew.length} crew${e.venue ? ` · ${e.venue}` : ""}`, href: "/events", external: false, sort: e.daysAway });
  }

  // Bills: final notices and anything unpaid due in the next 3 days.
  const bills = await db.select().from(schema.invoices).where(and(eq(schema.invoices.source, "email"), isNull(schema.invoices.paidAt), isNull(schema.invoices.dismissedAt), gte(schema.invoices.receivedAt, new Date(now.getTime() - 45 * 86_400_000)), inArray(schema.invoices.kind, ["invoice", "bill", "payment_request", "reminder"])));
  for (const b of bills) {
    if (isSale(b) || (b.xeroMatch as { baseline?: boolean } | null)?.baseline) continue;
    const d = b.dueDate ? days(b.dueDate, today) : null;
    if (!b.finalNotice && (d == null || d > 3 || d < -14)) continue;
    const key = `feed:bill:${b.id}`;
    if (ticked.has(key)) continue;
    const amount = b.amount == null ? "" : `${b.currency ?? ""} ${b.amount.toLocaleString("en-GB", { maximumFractionDigits: 0 })}`.trim();
    out.push({ key, urgency: b.finalNotice || (d != null && d <= 0) ? "now" : "soon", when: b.finalNotice ? "Final notice" : whenText(d!), tag: "Bill", title: `${b.vendor}${amount ? `, ${amount}` : ""}`, sub: b.finalNotice ? "final notice: pay or call them" : `due ${b.dueDate}`, href: "/bills", external: false, sort: d ?? -1 });
  }

  // Within each section the most serious kind first: a car that can't race, then decisions, bills,
  // today's diary, then the team.
  const order = { now: 0, soon: 1, later: 2 };
  const weight: Record<FeedItem["tag"], number> = { Expiry: 0, "To confirm": 1, Bill: 2, Calendar: 3, Team: 4 };
  return out.sort((a, b) => order[a.urgency] - order[b.urgency] || (a.urgency === "later" ? 0 : weight[a.tag] - weight[b.tag]) || a.sort - b.sort);
}
