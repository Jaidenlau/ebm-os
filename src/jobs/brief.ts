import { env } from "@/lib/env";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import * as xero from "@/connectors/xero";
import { pendingItems } from "./scan-inbox";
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
  const earl = (await listConnections("google")).find((c) => !c.label.includes("autoploy"));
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
  return `${when}  ${e.title}${e.location ? ` (${e.location})` : ""}`;
}

export function briefText(b: Brief): string {
  const z = env.timezone;
  const L: string[] = [`EBM brief, ${dfmt(b.date, z)}`, ""];
  L.push("TODAY");
  L.push(...(b.today.length ? b.today.map((e) => "  " + evLine(e, z)) : ["  Nothing in the calendar"]));
  L.push("", "TOMORROW");
  L.push(...(b.tomorrow.length ? b.tomorrow.map((e) => "  " + evLine(e, z)) : ["  Nothing in the calendar"]));
  L.push("", `TO CONFIRM (${b.pending.count})`);
  L.push(...(b.pending.count ? b.pending.top.map((p) => `  ${dfmt(p.start, p.timezone)} ${p.title}`) : ["  Nothing waiting"]));
  if (b.pending.count > 5) L.push(`  and ${b.pending.count - 5} more`);
  L.push("", "BILLS DUE THIS WEEK");
  for (const c of b.bills) {
    L.push(`  ${c.company}: ${c.dueThisWeek} due, ${money(c.total, c.currency)}${c.overdue ? `. Overdue: ${c.overdue}, ${money(c.overdueTotal, c.currency)}` : ""}`);
    for (const i of c.items) L.push(`    ${i.due}  ${i.who}  ${money(i.amount, c.currency)}`);
  }
  if (b.problems.length) L.push("", "PROBLEMS", ...b.problems.map((p) => "  " + p));
  L.push("", "Open EBM OS: " + (process.env.APP_URL ?? "https://web-production-d80c0.up.railway.app"));
  return L.join("\n");
}

export function briefHtml(b: Brief): string {
  const z = env.timezone;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const sec = (title: string, rows: string[]) =>
    `<h3 style="margin:18px 0 6px;font-size:13px;letter-spacing:.06em;color:#FF741F">${title}</h3>` +
    (rows.length ? rows.map((r) => `<div style="padding:4px 0;border-bottom:1px solid #eee">${r}</div>`).join("") : `<div style="color:#999">Nothing</div>`);
  const ev = (e: BriefEvent) =>
    `<span style="color:#666;display:inline-block;width:92px">${e.allDay ? "All day" : tfmt(e.start, z) + (e.end ? "–" + tfmt(e.end, z) : "")}</span> ${esc(e.title)}${e.location ? ` <span style="color:#999">${esc(e.location)}</span>` : ""}`;
  const url = process.env.APP_URL ?? "https://web-production-d80c0.up.railway.app";
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#1c1c1e;font-size:15px;line-height:1.45">
<div style="font-size:18px;font-weight:600">${dfmt(b.date, z)}</div>
${sec("TODAY", b.today.map(ev))}
${sec("TOMORROW", b.tomorrow.map(ev))}
${sec(`TO CONFIRM (${b.pending.count})`, b.pending.top.map((p) => `${esc(p.title)} <span style="color:#999">${dfmt(p.start, p.timezone)}</span>`).concat(b.pending.count > 5 ? [`<a href="${url}" style="color:#FF741F">and ${b.pending.count - 5} more</a>`] : []))}
${sec("BILLS DUE THIS WEEK", b.bills.map((c) => `<b>${esc(c.company)}</b>: ${c.dueThisWeek} due, ${money(c.total, c.currency)}${c.overdue ? ` <span style="color:#c00">· overdue ${c.overdue}, ${money(c.overdueTotal, c.currency)}</span>` : ""}` + c.items.map((i) => `<div style="color:#666;padding-left:12px">${i.due} ${esc(i.who)} ${money(i.amount, c.currency)}</div>`).join("")))}
${b.problems.length ? sec("PROBLEMS", b.problems.map(esc)) : ""}
<p style="margin-top:24px"><a href="${url}" style="background:#1c1c1e;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open EBM OS</a></p>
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
