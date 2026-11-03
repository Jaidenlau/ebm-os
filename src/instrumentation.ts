// Runs once when the server starts and schedules everything:
//   every 5 min   read new email, bill alerts, calendar (each step on its own: one failing never blocks the others)
//   every 30 min  new bills in Xero
//   every 15 min  watchdog (emails Autoploy if anything has stopped working)
//   03:15 daily   catch-up: re-list the last 3 days of email, process anything missed; Xero check
//   07:00 daily   morning brief
// Each job is wrapped so one failure never stops the others, and every failure is reported.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.EBM_SCHEDULER === "off") return;
  const { Cron } = await import("croner");
  const { env } = await import("@/lib/env");
  const { ingest } = await import("@/jobs/ingest");
  const { syncCalendar } = await import("@/jobs/calendar");
  const { processNewInvoices, pollXero, reconcileWithXero } = await import("@/jobs/invoices");
  const { forwardBills } = await import("@/jobs/hubdoc");
  const { scanSent, markReplies } = await import("@/jobs/asks");
  const { triageNew, closeReplied } = await import("@/jobs/triage");
  const { syncFleet } = await import("@/jobs/fleet");
  const { runWatchdog } = await import("@/jobs/watchdog");
  const { sendBrief } = await import("@/jobs/brief");
  const { opsAlert } = await import("@/lib/alerts");

  const guard = (name: string, fn: () => Promise<unknown>) => async () => {
    try {
      const r = await fn();
      if (r) console.log(`[${name}]`, JSON.stringify(r).slice(0, 400));
    } catch (e) {
      const msg = (e as Error).message;
      console.error(`[${name}] failed:`, msg);
      await opsAlert(`job:${name}`, `${name} failed`, msg.slice(0, 1000)); // once a day per job
    }
  };

  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      return await fn();
    } catch (e) {
      const msg = (e as Error).message;
      console.error(`[${name}] failed:`, msg);
      await opsAlert(`job:${name}`, `${name} failed`, msg.slice(0, 1000)); // once a day per job
      return { error: msg.slice(0, 200) };
    }
  };

  // Alerts run straight after reading, before the calendar, so a calendar problem can never hold up a bill.
  const mailCycle = async () => {
    const r = await step("mail-read", () => ingest());
    const alerts = await step("bill-alerts", () => processNewInvoices());
    const hubdoc = await step("hubdoc", () => forwardBills());
    const cal = await step("calendar", () => syncCalendar());
    // Last, so it never holds up a bill: what Earl asked the team for, and who has answered.
    const asks = await step("waiting-on", async () => ({ sent: await scanSent(), answered: await markReplies() }));
    const needs = await step("needs-you", async () => ({ triaged: await triageNew(), answered: await closeReplied() }));
    return { ingest: r, alerts, hubdoc, calendar: cal, asks, needs };
  };

  new Cron("*/5 * * * *", { protect: true }, guard("mail", mailCycle));
  new Cron("*/30 * * * *", { protect: true }, guard("xero", pollXero));
  new Cron("40 */3 * * *", { protect: true }, guard("fleet", syncFleet));
  new Cron("*/15 * * * *", { protect: true }, guard("watchdog", runWatchdog));
  new Cron("15 3 * * *", { timezone: env.timezone, protect: true }, guard("catch-up", async () => {
    const r = await ingest({ windowQuery: "newer_than:3d" });
    const x = await reconcileWithXero();
    return { ingest: r, xero: x };
  }));

  const to = process.env.BRIEF_TO;
  const from = process.env.BRIEF_FROM;
  if (to && from) new Cron(process.env.BRIEF_CRON ?? "0 7 * * *", { timezone: env.timezone, protect: true }, guard("brief", () => sendBrief(to, from)));

  // First cycle right away instead of waiting up to 5 minutes after a deploy.
  setTimeout(guard("mail", mailCycle), 20_000);
  setTimeout(guard("fleet", syncFleet), 60_000);
  console.log(`[scheduler] mail every 5 min, Xero every 30 min, watchdog every 15 min, brief 07:00 ${env.timezone}${to ? ` to ${to}` : " (off)"}`);
}
