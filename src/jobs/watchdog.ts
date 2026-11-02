import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { listConnections } from "@/connectors/vault";
import { getSetting, setSetting } from "@/lib/settings";
import { alertOnce } from "@/lib/alerts";
import { scannedMailboxes } from "./ingest";
import { isTokenOwner } from "@/connectors/xero";
import { overdueAlerts } from "./invoices";

// Watches the system itself. If anything stops working it says so, loudly, within 15 minutes:
// scans stalled, a mailbox disconnected, Xero disconnected, emails or calendar entries failing,
// or Google access about to expire. The same checks back /api/health/deep, which an outside
// monitor (GitHub Actions) calls so we hear about it even if this whole server is down.

// critical = email is not being read or alerts cannot be sent. Those also fail the outside monitor,
// because the server may not be able to tell anyone itself.
export type Health = { ok: boolean; problems: string[]; critical: string[]; lastScanMinutesAgo: number | null; emailsToday: number; failedToday: number };

export async function checkHealth(): Promise<Health> {
  const problems: string[] = [];
  const critical: string[] = [];
  const crit = (p: string) => { problems.push(p); critical.push(p); };
  const db = await getDb();

  if (!process.env.SCAN_MAILBOXES) crit("No mailbox is set to be scanned (SCAN_MAILBOXES missing)");

  const hb = await getSetting<{ at: string }>("ingest:lastOk");
  const ago = hb ? Math.round((Date.now() - new Date(hb.at).getTime()) / 60_000) : null;

  const ai = await getSetting<{ since: string; reason: string } | null>("ai:down");
  if (ai) crit(`AI unavailable since ${new Date(ai.since).toUTCString().slice(17, 22)} UTC: ${ai.reason.includes("credit") ? "Anthropic credit has run out, top it up" : ai.reason.slice(0, 80)}`);

  const conns = await listConnections();
  const boxes = scannedMailboxes(conns);
  if (process.env.SCAN_MAILBOXES && !boxes.length) crit("The mailbox to scan is not connected");
  for (const c of boxes) {
    if (c.lastError) crit(`Gmail ${c.label}: ${c.lastError}`);
    const exp = c.meta?.expiresAt as string | undefined;
    if (exp) {
      const days = (new Date(exp).getTime() - Date.now()) / 86_400_000;
      if (days < 2) {
        const p = `Google access for ${c.label} ${days < 0 ? "has expired" : `expires ${new Date(exp).toUTCString().slice(0, 16)}`}: it must be reconnected`;
        if (days < 0) crit(p);
        else problems.push(p);
      }
    }
  }
  // Alerts must be able to go out: who to, from which account, and did the last one actually send?
  if (!process.env.ALERT_TO) crit("No one is set to receive bill alerts (ALERT_TO missing)");
  // Only the cause, not its knock-on effects: while the AI or the mailbox is down, "not scanned" and
  // "emails waiting" follow from it and would only repeat the same news.
  const rootCause = critical.length > 0;
  if (process.env.EBM_SCHEDULER !== "off" && !rootCause) {
    if (ago == null) crit("Email has never been scanned");
    else if (ago > 30) crit(`Email has not been scanned for ${ago} minutes`);
  }

  const from = process.env.BRIEF_FROM;
  if (!from) crit("No account is set to send alerts (BRIEF_FROM missing)");
  else if (!from.startsWith("google:")) crit(`Alerts are set to send from "${from}", which is not a connected Google account`);
  else {
    const s = conns.find((c) => c.id === from.toLowerCase());
    if (!s) crit("The account that sends alerts is not connected");
    else {
      if (s.lastError) crit(`Alert sender: ${s.lastError}`);
      const exp = s.meta?.expiresAt as string | undefined;
      if (exp && new Date(exp).getTime() - Date.now() < 2 * 86_400_000) crit(`Google access for the alert sender ${new Date(exp).getTime() < Date.now() ? "has expired" : "expires within 2 days"}: it must be reconnected`);
    }
  }
  const lastSend = await getSetting<{ ok: boolean; at: string; error?: string }>("alerts:lastSend");
  if (lastSend && !lastSend.ok) crit(`The last alert email could not be sent (${lastSend.error ?? "unknown error"})`);
  const late = await overdueAlerts();
  if (late) crit(`${late} bill alert${late > 1 ? "s" : ""} should have gone out more than 10 minutes ago and haven't`);
  if (isTokenOwner()) {
    const x = conns.find((c) => c.id === "xero:auth");
    if (!x) problems.push("Xero is not connected");
    else if (x.lastError) problems.push(`Xero: ${x.lastError}`);
  }

  const since = new Date(Date.now() - 24 * 3600_000);
  const [{ n: emailsToday }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.emails).where(gte(schema.emails.receivedAt, since));
  const [{ n: failedToday }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.emails).where(and(eq(schema.emails.status, "failed"), gte(schema.emails.receivedAt, since)));
  if (failedToday) problems.push(`${failedToday} email(s) could not be read in the last 24h`);
  const [{ n: stuck }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.emails)
    .where(and(inArray(schema.emails.status, ["new", "retry"]), sql`${schema.emails.receivedAt} < now() - interval '2 hours'`));
  if (stuck && !rootCause) problems.push(`${stuck} email(s) waiting more than 2 hours to be read`);
  const [{ n: calFailed }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.scheduleItems).where(eq(schema.scheduleItems.status, "failed"));
  if (calFailed) problems.push(`${calFailed} date(s) could not be added to the calendar`);

  return { ok: problems.length === 0, problems, critical, lastScanMinutesAgo: ago, emailsToday, failedToday };
}

// How Autoploy hears about problems, so it is told without being flooded:
// - one email when a new kind of problem appears,
// - one reminder a day while anything is still wrong,
// - one email when everything has been fine for two checks in a row (about 30 minutes).
// A problem that comes and goes during the same incident is not reported again.
export type WatchState = { seen: string[]; problems: string[]; since: string; lastSent: string; clearSince?: string };
const kindOf = (p: string) => p.replace(/\d+/g, "#");

export function opsDecision(prev: WatchState | null, problems: string[], now = new Date()): { send: null | "new" | "reminder" | "fixed"; next: WatchState | null } {
  const iso = now.toISOString();
  if (!problems.length) {
    if (!prev) return { send: null, next: null };
    if (!prev.clearSince) return { send: null, next: { ...prev, clearSince: iso } };
    if (now.getTime() - Date.parse(prev.clearSince) >= 25 * 60_000) return { send: "fixed", next: null };
    return { send: null, next: prev };
  }
  const kinds = [...new Set(problems.map(kindOf))];
  if (!prev) return { send: "new", next: { seen: kinds, problems, since: iso, lastSent: iso } };
  const fresh = kinds.filter((k) => !prev.seen.includes(k));
  const next: WatchState = { seen: [...new Set([...prev.seen, ...kinds])], problems, since: prev.since, lastSent: prev.lastSent };
  if (fresh.length) return { send: "new", next: { ...next, lastSent: iso } };
  if (now.getTime() - Date.parse(prev.lastSent) >= 24 * 3600_000) return { send: "reminder", next: { ...next, lastSent: iso } };
  return { send: null, next };
}

export function opsMessage(send: "new" | "reminder" | "fixed", problems: string[], prev: WatchState | null): { subject: string; text: string } {
  const list = problems.map((p) => `- ${p}`).join("\n");
  const nothingLost = problems.some((p) => /^AI unavailable|^Gmail /.test(p)) ? "\n\nNothing is lost: emails wait in the queue and are read as soon as this is fixed." : "";
  const rhythm = "\n\nYou'll get one reminder a day while this lasts, and one email when it's fixed.";
  if (send === "fixed") return { subject: "[EBM OS] Fixed: everything is working again", text: `No problems since ${new Date(prev?.clearSince ?? Date.now()).toUTCString().slice(0, 22)} UTC.\n\nIt had been:\n${(prev?.problems ?? []).map((p) => `- ${p}`).join("\n")}` };
  if (send === "reminder") return { subject: `[EBM OS] Still not fixed: ${problems[0].slice(0, 80)}`, text: `Still wrong:\n${list}${nothingLost}${rhythm}` };
  return { subject: `[EBM OS] Problem: ${problems[0].slice(0, 80)}`, text: `What's wrong:\n${list}${nothingLost}${rhythm}` };
}

export async function runWatchdog() {
  const h = await checkHealth();
  const prev = await getSetting<WatchState>("watchdog:state");
  const d = opsDecision(prev, h.problems);
  if (d.send) {
    const { subject, text } = opsMessage(d.send, h.problems, prev);
    try {
      await alertOnce(`ops:watch:${d.send}:${new Date().toISOString()}`, process.env.OPS_ALERT_TO ?? "jaiden@autoploy.us", subject, text);
    } catch (e) {
      console.error(`[watchdog] could not send "${subject}": ${(e as Error).message}`);
      return h; // state unchanged: the next check tries again
    }
  }
  await setSetting("watchdog:state", d.next);
  return h;
}
