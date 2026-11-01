import { env } from "@/lib/env";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import * as xero from "@/connectors/xero";
import { pendingItems, isScannedMailbox } from "./scan-inbox";
import { toInstant } from "@/lib/extract";
import { log } from "@/lib/activity";

// The morning brief: what is on today and tomorrow, what is waiting for a decision,
// and what money is due this week. Short on purpose.

export type BriefEvent = { title: string; start: Date; end: Date | null; allDay: boolean; location?: string };
export type Brief = {
  date: Date;
  today: BriefEvent[];
  tomorrow: BriefEvent[];
  pending: { count: number; top: { title: string; start: Date; timezone: string }[] };
  bills: { company: string; currency: string; dueThisWeek: number; total: number; overdue: number; overdueTotal: number; items: { who: string; amount: number; due: string }[] }[];
  problems: string[];
};

function dayBounds(d: Date, zone: string) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  const ymd = fmt.format(d); // YYYY-MM-DD in Earl's zone
  const start = toInstant(`${ymd}T00:00`, zone);
  return { ymd, start, end: new Date(start.getTime() + 86_400_000) };
}

export async function buildBrief(now = new Date()): Promise<Brief> {
  const zone = env.timezone;
  const problems: string[] = [];
  const t = dayBounds(now, zone);
  const tm = dayBounds(new Date(t.end.getTime() + 1000), zone);

  // Calendar: primary calendar of the principal's mailbox.
  let events: BriefEvent[] = [];
  const earl = (await listConnections("google")).find((c) => isScannedMailbox(c.label));
  if (earl) {
    try {
      const token = await google.accessToken(earl.id);
      const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
      url.searchParams.set("timeMin", t.start.toISOString());
      url.searchParams.set("timeMax", tm.end.toISOString());
      url.searchParams.set("singleEvents", "true");
      url.searchParams.set("orderBy", "startTime");
      const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      const j = (await r.json()) as { items?: { summary?: string; location?: string; start: { dateTime?: string; date?: string }; end: { dateTime?: string; date?: string } }[] };
      events = (j.items ?? []).map((e) => ({
        title: e.summary ?? "(no title)",
        allDay: !e.start.dateTime,
        start: new Date(e.start.dateTime ?? e.start.date + "T00:00:00Z"),
        end: e.end.dateTime ? new Date(e.end.dateTime) : null,
        location: e.location,
      }));
    } catch (e) {
      problems.push(`Calendar: ${(e as Error).message.slice(0, 120)}`);
    }
  } else problems.push("No Google account connected");

  const inDay = (ev: BriefEvent, d: { start: Date; end: Date; ymd: string }) =>
    ev.allDay ? ev.start.toISOString().slice(0, 10) === d.ymd : ev.start >= d.start && ev.start < d.end;

  // Pending confirmations.
  const pend = await pendingItems();

  // Bills due within 7 days, per company.
  const bills: Brief["bills"] = [];
  try {
    for (const tnt of await xero.listTenants()) {
      const inv = await xero.invoices(tnt.tenantId, { status: "AUTHORISED", type: "ACCPAY" });
      const week = new Date(now.getTime() + 7 * 86_400_000);
      const upcoming = inv.filter((i) => new Date(i.DueDateString) >= t.start && new Date(i.DueDateString) <= week).sort((a, b) => a.DueDateString.localeCompare(b.DueDateString));
      const late = inv.filter((i) => new Date(i.DueDateString) < t.start);
      const org = await xero.organisation(tnt.tenantId);
      bills.push({
        company: tnt.tenantName,
        currency: org.BaseCurrency,
        dueThisWeek: upcoming.length,
        total: upcoming.reduce((s, i) => s + i.AmountDue, 0),
        overdue: late.length,
        overdueTotal: late.reduce((s, i) => s + i.AmountDue, 0),
        items: upcoming.slice(0, 5).map((i) => ({ who: i.Contact.Name, amount: i.AmountDue, due: i.DueDateString.slice(0, 10) })),
      });
    }
  } catch (e) {
    problems.push(`Xero: ${(e as Error).message.slice(0, 120)}`);
  }

  return {
    date: now,
    today: events.filter((e) => inDay(e, t)),
    tomorrow: events.filter((e) => inDay(e, tm)),
    pending: { count: pend.length, top: pend.slice(0, 5).map((p) => ({ title: p.title, start: p.startAt, timezone: p.timezone })) },
    bills,
    problems,
  };
}

// ---- rendering ----

const tfmt = (d: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
const dfmt = (d: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long" }).format(d);
const money = (n: number, c: string) => `${c} ${n.toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;

function evLine(e: BriefEvent, zone: string) {
  const when = e.allDay ? "All day" : `${tfmt(e.start, zone)}${e.end ? "–" + tfmt(e.end, zone) : ""}`;
  return `${when}  ${cleanTitle(e.title)}`;
}

export function briefText(b: Brief): string {
  const L = briefLines(b);
  return [`EBM brief, ${dfmt(b.date, env.timezone)}`, "", `Today: ${L.today}`, "", `Tomorrow: ${L.tomorrow}`, "", L.confirm, "", `Bills. ${L.bills.join(" ")}`, ...(L.problems.length ? ["", `Problems: ${L.problems.join(" ")}`] : []), "", "Open EBM OS: " + (process.env.APP_URL ?? "https://web-production-d80c0.up.railway.app")].join("\n");
}

// Plain title: no emojis, no URLs, no decorative symbols.
export function cleanTitle(t: string): string {
  return t
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200B}-\u{200D}]/gu, "")
    .replace(/\s*[|•·]\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const shortDate = (d: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" }).format(d);

// Sentences, not tables. Reads like a note someone typed.
export function briefLines(b: Brief): { today: string; tomorrow: string; confirm: string; bills: string[]; problems: string[] } {
  const z = env.timezone;
  const ev = (e: BriefEvent) => (e.allDay ? `${cleanTitle(e.title)} (all day)` : `${cleanTitle(e.title)} at ${tfmt(e.start, z)}`);
  const join = (xs: string[]) => (xs.length <= 1 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]);
  const today = b.today.length ? join(b.today.map(ev)) + "." : "Nothing in the calendar.";
  const tomorrow = b.tomorrow.length ? join(b.tomorrow.map(ev)) + "." : "Nothing in the calendar.";
  const confirm = b.pending.count === 0 ? "Nothing waiting for you to confirm." : b.pending.count === 1 ? `1 date is waiting for you to confirm: ${b.pending.top[0].title}.` : `${b.pending.count} dates are waiting for you to confirm, starting with ${b.pending.top[0].title} on ${shortDate(b.pending.top[0].start, b.pending.top[0].timezone)}.`;
  const bills = b.bills.map((c) => {
    const parts: string[] = [];
    if (c.dueThisWeek) {
      const big = c.items[0];
      parts.push(`${c.dueThisWeek} bill${c.dueThisWeek > 1 ? "s" : ""} due this week, ${money(c.total, c.currency)}${big ? `, the biggest ${big.who} ${money(big.amount, c.currency)} on ${shortDate(new Date(big.due), z)}` : ""}`);
    } else parts.push("nothing due this week");
    if (c.overdue) parts.push(`${c.overdue} overdue, ${money(c.overdueTotal, c.currency)}`);
    return `${c.company}: ${parts.join(". ")}.`;
  });
  return { today, tomorrow, confirm, bills, problems: b.problems };
}

export function briefHtml(b: Brief): string {
  const z = env.timezone;
  const L = briefLines(b);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const url = process.env.APP_URL ?? "https://web-production-d80c0.up.railway.app";
  const p = (label: string, text: string) => `<p style="margin:0 0 18px"><b>${label}</b><br>${esc(text)}</p>`;
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px 20px;color:#1c1c1e;font-size:19px;line-height:1.55">
<p style="margin:0 0 22px;font-size:22px;font-weight:700">${dfmt(b.date, z)}</p>
${p("Today", L.today)}
${p("Tomorrow", L.tomorrow)}
${p("To confirm", L.confirm)}
${p("Bills", L.bills.join(" "))}
${L.problems.length ? p("Problems", L.problems.join(" ")) : ""}
<p style="margin-top:28px"><a href="${url}" style="display:inline-block;background:#1c1c1e;color:#fff;padding:14px 22px;border-radius:10px;text-decoration:none;font-size:18px;font-weight:600">Open EBM OS</a></p>
</div>`;
}

// ---- delivery via Gmail (needs a connection with gmail.send) ----

export async function sendBrief(to: string, senderConnectionId: string) {
  const b = await buildBrief();
  const subject = `EBM brief, ${dfmt(b.date, env.timezone)}`;
  const boundary = "ebm" + Date.now();
  const raw = [
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "",
    briefText(b),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "",
    briefHtml(b),
    `--${boundary}--`,
  ].join("\r\n");
  const token = await google.accessToken(senderConnectionId);
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(raw).toString("base64url") }),
  });
  if (!res.ok) throw new Error(`Gmail send ${res.status}: ${(await res.text()).slice(0, 200)}`);
  await log("system", "brief.sent", { to, today: b.today.length, tomorrow: b.tomorrow.length, pending: b.pending.count });
  return b;
}
