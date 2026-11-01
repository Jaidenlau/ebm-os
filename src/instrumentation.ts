// Runs once when the server starts. Checks mail every 10 minutes.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.EBM_SCHEDULER === "off") return;
  const { Cron } = await import("croner");
  const { scanInbox } = await import("@/jobs/scan-inbox");
  new Cron("*/10 * * * *", { protect: true }, async () => {
    try {
      const r = await scanInbox({ max: 30 });
      const n = r.reduce((s, x) => s + x.items, 0);
      if (n) console.log(`[scheduler] ${n} new items to confirm`);
    } catch (e) {
      console.error("[scheduler] scan failed:", (e as Error).message);
    }
  });
  const { sendBrief } = await import("@/jobs/brief");
  const { env } = await import("@/lib/env");
  const to = process.env.BRIEF_TO;
  const from = process.env.BRIEF_FROM;
  if (to && from) {
    new Cron(process.env.BRIEF_CRON ?? "0 7 * * *", { timezone: env.timezone, protect: true }, async () => {
      try {
        const b = await sendBrief(to, from);
        console.log(`[scheduler] brief sent to ${to}: ${b.today.length} today, ${b.pending.count} pending`);
      } catch (e) {
        console.error("[scheduler] brief failed:", (e as Error).message);
      }
    });
    console.log(`[scheduler] daily brief at 07:00 ${env.timezone} to ${to}`);
  }
  console.log("[scheduler] inbox scan every 10 min");
}
