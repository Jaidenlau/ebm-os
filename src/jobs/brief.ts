import { and, eq, gte, inArray } from "drizzle-orm";
import { env } from "@/lib/env";
import { isSale } from "./invoices";
import { getDb, schema } from "@/db";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import * as xero from "@/connectors/xero";
import { scannedMailboxes } from "./ingest";
import { getSetting } from "@/lib/settings";
import { checkHealth } from "./watchdog";
import { log } from "@/lib/activity";
import { waitingSummary } from "./asks";
import { openP1 } from "./triage";
import { fleetStatus } from "./fleet";
import { currentWhereabouts } from "./location";
import { listEvents } from "./events";
import { lc } from "@/lib/fleet";
import { isAutomated } from "@/lib/triage";

// The morning brief. Plain sentences, big type, nothing to click through unless he wants to.

export type BriefEvent = { title: string; start: Date; allDay: boolean };
export type Brief = {
  date: Date;
  today: BriefEvent[];
  tomorrow: BriefEvent[];
  added: { count: number; emails: number; examples: string[] };
  newBills: { vendor: string; amount: number | null; currency: string | null; dueDate: string | null; entity: string | null }[];
  notInXero: { vendor: string; amount: number | null; currency: string | null }[];
  xeroBills: { company: string; currency: string; dueThisWeek: number; total: number; overdue: number; overdueTotal: number; biggest: { who: string; amount: number; due: string } | null }[];
  unreadable: string[];
  problems: string[];
  needsYou?: { why: string; from: string; due: string | null }[];
  place?: string | null;
  events?: string[];
  fleet?: { expired: string[]; soon: string[] } | null;
  waitingOn?: { people: { name: string; count: number; oldestDays: number; overdue: number }[]; repliedToday: number } | null;
};

const tfmt = (d: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
const dfmt = (d: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long" }).format(d);
const shortYmd = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const money = (n: number | null, c: string | null) => (n == null ? "amount unclear" : `${c ?? ""} ${n.toLocaleString("en-GB", { maximumFractionDigits: 0 })}`.trim());

// Plain title: no emojis, no URLs, no decorative symbols.
export function cleanTitle(t: string): string {
  return t
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200B}-\u{200D}]/gu, "")
    .replace(/\s*[|•·]\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function ymdIn(d: Date, zone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export async function buildBrief(now = new Date()): Promise<Brief> {
  const z = env.timezone;
  const problems: string[] = [];
  const db = await getDb();
  const todayYmd = ymdIn(now, z);
  const tomorrowYmd = ymdIn(new Date(now.getTime() + 86_400_000), z);

  // Calendar: his own calendar plus the EBM OS one.
  let events: (BriefEvent & { ymd: string })[] = [];
  const box = scannedMailboxes(await listConnections("google"))[0];
  if (box) {
    try {
      const cals = ["primary"];
      const ebm = await getSetting<{ id: string }>(`cal:${box.id}`);
      if (ebm?.id) cals.push(ebm.id);
      const from = new Date(now.getTime() - 86_400_000);
      const to = new Date(now.getTime() + 3 * 86_400_000);
      for (const c of cals) {
        for (const e of await google.listEvents(box.id, c, from, to)) {
          const allDay = !e.start.dateTime;
          const start = new Date(e.start.dateTime ?? e.start.date + "T00:00:00Z");
          events.push({ title: cleanTitle(e.summary ?? "(no title)"), start, allDay, ymd: allDay ? e.start.date! : ymdIn(start, z) });
        }
      }
      events = events.sort((a, b) => a.start.getTime() - b.start.getTime());
    } catch (e) {
      problems.push(`Calendar could not be read: ${(e as Error).message.slice(0, 100)}`);
    }
  }

  const since = new Date(now.getTime() - 24 * 3600_000);
  const added = await db.select().from(schema.scheduleItems).where(and(eq(schema.scheduleItems.status, "added"), gte(schema.scheduleItems.decidedAt, since)));
  const bills = (await db.select().from(schema.invoices).where(and(gte(schema.invoices.createdAt, since), gte(schema.invoices.receivedAt, new Date(now.getTime() - 4 * 86_400_000)), inArray(schema.invoices.kind, ["invoice", "bill", "payment_request", "reminder", "statement"])))).filter(
    (b) => !(b.xeroMatch as { baseline?: boolean } | null)?.baseline && !b.paidAt && !b.dismissedAt && !isSale(b), // not history, not dealt with, not our own invoice
  );
  const notInXero = await db.select().from(schema.invoices).where(eq(schema.invoices.status, "not_in_xero"));
  const recentMail = await db.select({ notes: schema.emails.notes, kinds: schema.emails.kinds, subject: schema.emails.subject, from: schema.emails.from }).from(schema.emails).where(gte(schema.emails.receivedAt, since));
  // (A bill re-read later, e.g. after an outage, is not "new": it must also have arrived in the last few days.)
  // Emails that looked like a bill, but neither read found one: worth a human look.
  const maybeBills = recentMail.filter((m) => m.kinds.includes("possible_invoice") && !isAutomated(m.from, m.subject)).map((m) => `"${cleanTitle(m.subject).slice(0, 60)}" from ${m.from.replace(/<.*>/, "").trim() || m.from} looked like a bill, but I couldn't find one in it`);

  const xeroBills: Brief["xeroBills"] = [];
  if (xero.isTokenOwner()) {
    try {
      const tenants = (await getSetting<xero.TenantInfo[]>("xero:tenants")) ?? [];
      const week = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
      for (const t of tenants) {
        const inv = await xero.invoices(t.tenantId, { status: "AUTHORISED", type: "ACCPAY" });
        const upcoming = inv.filter((i) => i.DueDateString.slice(0, 10) >= todayYmd && i.DueDateString.slice(0, 10) <= week).sort((a, b) => b.AmountDue - a.AmountDue);
        const late = inv.filter((i) => i.DueDateString.slice(0, 10) < todayYmd);
        xeroBills.push({
          company: t.name,
          currency: t.baseCurrency,
          dueThisWeek: upcoming.length,
          total: upcoming.reduce((s, i) => s + i.AmountDue, 0),
          overdue: late.length,
          overdueTotal: late.reduce((s, i) => s + i.AmountDue, 0),
          biggest: upcoming[0] ? { who: upcoming[0].Contact.Name, amount: upcoming[0].AmountDue, due: upcoming[0].DueDateString.slice(0, 10) } : null,
        });
      }
    } catch (e) {
      problems.push(`Xero could not be read: ${(e as Error).message.slice(0, 100)}`);
    }
  }

  const needsYou = await openP1().then((r) => r.map((x) => ({ why: x.why, from: x.from.replace(/<.*>/, "").replace(/"/g, "").trim(), due: x.dueDate }))).catch(() => []);
  const fleet = await fleetStatus(now)
    .then((f) => {
      if (!f) return null;
      const byCar = (list: typeof f.issues, withDate: boolean) => {
        const m = new Map<string, string[]>();
        for (const i of list) m.set(i.car, [...(m.get(i.car) ?? []), `${lc(i.part)}${withDate ? ` ${shortYmd(i.expiry!)}` : ""}`]);
        return [...m].map(([car, parts]) => `${car} (${parts.join(", ")})`);
      };
      return { expired: byCar(f.issues.filter((i) => i.state === "expired"), false), soon: byCar(f.issues.filter((i) => i.state !== "expired"), true) };
    })
    .catch(() => null);
  const waitingOn = await waitingSummary(now).catch((e) => { problems.push(`Waiting-on list could not be read: ${(e as Error).message.slice(0, 100)}`); return null; });

  const health = await checkHealth().catch((e) => ({ problems: [`Health check failed: ${(e as Error).message}`] }));

  return {
    date: now,
    today: events.filter((e) => e.ymd === todayYmd),
    tomorrow: events.filter((e) => e.ymd === tomorrowYmd),
    added: { count: added.length, emails: new Set(added.map((a) => a.emailId)).size, examples: added.slice(0, 3).map((a) => a.title) },
    newBills: bills.sort((a, b) => (b.usdApprox ?? 0) - (a.usdApprox ?? 0)).map((b) => ({ vendor: b.vendor, amount: b.amount, currency: b.currency, dueDate: b.dueDate, entity: b.entity })),
    notInXero: notInXero.map((b) => ({ vendor: b.vendor, amount: b.amount, currency: b.currency })),
    xeroBills,
    unreadable: [...maybeBills, ...new Set(recentMail.flatMap((m) => m.notes))].slice(0, 6),
    problems: [...problems, ...health.problems],
    waitingOn,
    needsYou,
    fleet,
    place: (await currentWhereabouts().catch(() => null))?.place ?? null,
    events: (await listEvents().catch(() => []))
      .filter((e) => e.daysAway >= 0 && (e.daysAway <= 14 || e.blocked))
      .slice(0, 4)
      .map((e) => `${e.name} ${e.daysAway === 0 ? "today" : `in ${e.daysAway} days`}: ${e.blocked ? `${e.checks.filter((c) => !c.ok).map((c) => c.tab).join(", ")} can't race` : `${e.cars.length} car${e.cars.length === 1 ? "" : "s"}, all legal`}`),
  };
}

const join = (xs: string[]) => (xs.length <= 1 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]);

export function briefLines(b: Brief) {
  const z = env.timezone;
  const ev = (e: BriefEvent) => (e.allDay ? `${e.title} (all day)` : `${e.title} at ${tfmt(e.start, z)}`);
  const out: { label: string; text: string }[] = [];
  if (b.needsYou?.length) out.push({ label: "Needs you", text: b.needsYou.map((n) => `${n.why.replace(/[.\s]+$/, "")}${n.due ? ` (by ${shortYmd(n.due)})` : ""}`).join(". ") + "." });
  out.push({ label: "Today", text: b.today.length ? join(b.today.map(ev)) + "." : "Nothing in the calendar." });
  out.push({ label: "Tomorrow", text: b.tomorrow.length ? join(b.tomorrow.map(ev)) + "." : "Nothing in the calendar." });
  if (b.added.count)
    out.push({ label: "Added to your calendar", text: `${b.added.count} date${b.added.count > 1 ? "s" : ""} from ${b.added.emails} email${b.added.emails > 1 ? "s" : ""}, including ${join(b.added.examples)}.` });

  const money: string[] = [];
  if (b.newBills.length) {
    const top = b.newBills[0];
    money.push(`${b.newBills.length} new bill${b.newBills.length > 1 ? "s" : ""} since yesterday. The biggest is ${top.vendor}, ${money2(top.amount, top.currency)}${top.dueDate ? `, due ${shortYmd(top.dueDate)}` : ""}${top.entity ? ` (${top.entity})` : ""}.`);
  }
  if (b.notInXero.length) money.push(`${b.notInXero.length} bill${b.notInXero.length > 1 ? "s have" : " has"} not shown up in Xero after 3 days: ${join(b.notInXero.slice(0, 3).map((x) => `${x.vendor} ${money2(x.amount, x.currency)}`))}.`);
  for (const c of b.xeroBills) {
    const parts = [c.dueThisWeek ? `${c.dueThisWeek} due this week, ${money2(c.total, c.currency)}${c.biggest ? `, the biggest ${c.biggest.who} ${money2(c.biggest.amount, c.currency)}` : ""}` : "nothing due this week"];
    if (c.overdue) parts.push(`${c.overdue} overdue, ${money2(c.overdueTotal, c.currency)}`);
    money.push(`${c.company}: ${parts.join(". ")}.`);
  }
  if (money.length) out.push({ label: "Money", text: money.join(" ") });
  if (b.events?.length) out.push({ label: "Events", text: b.events.join(". ") + "." });
  const fl = fleetLines(b);
  if (fl.length) out.push({ label: "Fleet", text: fl.join(". ") + "." });
  const w = waitingLines(b);
  if (w.length) out.push({ label: "Waiting on", text: w.join(". ") + "." });
  if (b.unreadable.length) out.push({ label: "Couldn't read", text: b.unreadable.join(". ") + ". Worth opening these yourself." });
  out.push({ label: "System", text: b.problems.length ? `Problem: ${b.problems.join(". ")}. Autoploy has been alerted.` : "Everything ran normally." });
  return out;
}
const money2 = money;

export function fleetLines(b: Brief): string[] {
  const f = b.fleet;
  if (!f) return [];
  const out: string[] = [];
  if (f.expired.length) out.push(`Expired, car can't race: ${f.expired.slice(0, 6).join(", ")}${f.expired.length > 6 ? ` and ${f.expired.length - 6} more` : ""}`);
  if (f.soon.length) out.push(`Expiring within 60 days: ${f.soon.slice(0, 5).join(", ")}${f.soon.length > 5 ? ` and ${f.soon.length - 5} more` : ""}`);
  return out;
}

// "Andrew: 3 with no answer, oldest 5 days, 1 late"
export function waitingLines(b: Brief): string[] {
  const w = b.waitingOn;
  if (!w) return [];
  const out = w.people.slice(0, 5).map((p) => `${p.name}: ${p.count} with no answer${p.count > 1 || p.oldestDays ? `, oldest ${p.oldestDays} day${p.oldestDays === 1 ? "" : "s"}` : ""}${p.overdue ? `, ${p.overdue} late` : ""}`);
  if (w.repliedToday) out.push(`${w.repliedToday} answer${w.repliedToday > 1 ? "s" : ""} came in since yesterday`);
  return out;
}

export function briefText(b: Brief): string {
  return [`EBM brief, ${dfmt(b.date, env.timezone)}${b.place ? ` (${b.place} time)` : ""}`, "", ...briefLines(b).flatMap((l) => [`${l.label}: ${l.text}`, ""]), "Open EBM OS: " + (process.env.APP_URL ?? "")].join("\n");
}

export function briefHtml(b: Brief): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const url = process.env.APP_URL ?? "";
  const z = env.timezone;
  const row = (label: string, text: string, strong = false) =>
    `<tr><td style="padding:14px 0;border-top:1px solid #e5e5ea;vertical-align:top;width:120px;color:#6e6e73;font-weight:600;font-size:15px;text-transform:uppercase;letter-spacing:.03em">${label}</td><td style="padding:14px 0 14px 12px;border-top:1px solid #e5e5ea;vertical-align:top;font-size:18px;line-height:1.5${strong ? ";font-weight:600" : ""}">${text}</td></tr>`;
  const list = (items: string[]) => items.map((x) => `<div style="margin:0 0 6px">${esc(x)}</div>`).join("");
  const ev = (e: BriefEvent) => (e.allDay ? e.title : `${tfmt(e.start, z)}  ${e.title}`);

  const rows: string[] = [];
  if (b.needsYou?.length) rows.push(row("Needs you", list(b.needsYou.map((n) => `${n.why.replace(/[.\s]+$/, "")}${n.due ? ` (by ${shortYmd(n.due)})` : ""}`)), true));
  rows.push(row("Today", b.today.length ? list(b.today.map(ev)) : `<span style="color:#6e6e73">Nothing in the calendar</span>`));
  rows.push(row("Tomorrow", b.tomorrow.length ? list(b.tomorrow.map(ev)) : `<span style="color:#6e6e73">Nothing in the calendar</span>`));
  const money: string[] = [];
  for (const nb of b.newBills.slice(0, 5)) money.push(`${nb.vendor}: ${money2(nb.amount, nb.currency)}${nb.dueDate ? `, due ${shortYmd(nb.dueDate)}` : ""}${nb.entity ? ` (${nb.entity})` : ""}`);
  if (b.newBills.length > 5) money.push(`and ${b.newBills.length - 5} smaller ones`);
  for (const x of b.notInXero.slice(0, 3)) money.push(`Not in Xero yet: ${x.vendor} ${money2(x.amount, x.currency)}`);
  for (const c of b.xeroBills) {
    money.push(`${c.company}: ${c.dueThisWeek ? `${c.dueThisWeek} due this week, ${money2(c.total, c.currency)}` : "nothing due this week"}${c.overdue ? `. ${c.overdue} overdue, ${money2(c.overdueTotal, c.currency)}` : ""}`);
  }
  if (money.length) rows.push(row(b.newBills.length ? "New bills" : "Money", list(money)));
  if (b.added.count) rows.push(row("Added", esc(`${b.added.count} new date${b.added.count > 1 ? "s" : ""} in your calendar, e.g. ${b.added.examples.slice(0, 2).join(", ")}`)));
  if (b.events?.length) rows.push(row("Events", list(b.events)));
  const fll = fleetLines(b);
  if (fll.length) rows.push(row("Fleet", list(fll)));
  const wl = waitingLines(b);
  if (wl.length) rows.push(row("Waiting on", list(wl)));
  if (b.unreadable.length) rows.push(row("Check", list(b.unreadable.slice(0, 3))));
  if (b.problems.length) rows.push(row("Problem", list(b.problems) + `<div style="color:#6e6e73">Autoploy has been told.</div>`));

  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px 20px;color:#1c1c1e">
<p style="margin:0 0 6px;font-size:24px;font-weight:700">${dfmt(b.date, z)}</p>
<p style="margin:0 0 18px;color:#6e6e73;font-size:15px">EBM OS morning brief${b.place ? `, times in ${esc(b.place)} time` : ""}</p>
<table style="width:100%;border-collapse:collapse">${rows.join("")}</table>
${url ? `<p style="margin-top:28px"><a href="${url}" style="display:inline-block;background:#1c1c1e;color:#fff;padding:13px 22px;border-radius:10px;text-decoration:none;font-size:17px;font-weight:600">Open EBM OS</a></p>` : ""}
</div>`;
}

export async function sendBrief(to: string, senderConnectionId: string, opts: { force?: boolean } = {}) {
  const b = await buildBrief();
  const { emailsPaused } = await import("@/lib/alerts");
  if (!opts.force && (await emailsPaused())) {
    await log("system", "brief.paused", { to });
    return b;
  }
  await google.sendEmail(senderConnectionId, { to, subject: `EBM brief, ${dfmt(b.date, env.timezone)}`, text: briefText(b), html: briefHtml(b) });
  await log("system", "brief.sent", { to, today: b.today.length, added: b.added.count, bills: b.newBills.length });
  return b;
}
