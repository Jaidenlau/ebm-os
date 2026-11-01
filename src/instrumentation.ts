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
  console.log("[scheduler] inbox scan every 10 min");
}
