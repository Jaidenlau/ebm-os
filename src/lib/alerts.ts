import { and, eq, isNull, lt } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { sendEmail } from "@/connectors/google";
import { log } from "./activity";
import { getSetting, setSetting } from "./settings";

// Two kinds of alert:
// - alert():    for Earl (money, deadlines). Recipient ALERT_TO.
// - opsAlert(): for Autoploy when the system itself has a problem. Recipient OPS_ALERT_TO.
// Each alert has a key; the same key is never sent twice. If sending fails, the key is released
// so the next run tries again (an alert is never "marked sent" without actually going out).

function sender(): string {
  const s = process.env.BRIEF_FROM;
  if (!s) throw new Error("BRIEF_FROM is not set: no account to send alerts from");
  return s;
}

// sent: it went out now. already_sent: it went out before. in_flight: another run is sending it right now.
// paused: emails are switched off; it is recorded as handled (so nothing floods out when they're back on).
export type AlertResult = "sent" | "already_sent" | "in_flight" | "paused";

// All alert and brief emails off: the "alerts:paused" setting (instant, no deploy) or ALERTS_PAUSED=true.
// Everything is still on the site (Bill Status, Waiting on, Brief, Status).
export async function emailsPaused(): Promise<boolean> {
  if (process.env.ALERTS_PAUSED === "true") return true;
  return (await getSetting<boolean>("alerts:paused").catch(() => null)) === true;
}
const STALE_CLAIM_MS = 10 * 60_000;

export async function alertOnce(key: string, to: string, subject: string, text: string, html?: string): Promise<AlertResult> {
  const db = await getDb();
  if (await emailsPaused()) {
    await db.insert(schema.alerts).values({ key, to: `paused:${to}`, subject, deliveredAt: new Date() }).onConflictDoNothing();
    return "paused";
  }
  const claimed = await db.insert(schema.alerts).values({ key, to, subject }).onConflictDoNothing().returning({ key: schema.alerts.key });
  if (!claimed.length) {
    const [row] = await db.select().from(schema.alerts).where(eq(schema.alerts.key, key));
    if (row?.deliveredAt) return "already_sent";
    // A claim that never finished (the process died mid-send) is taken over after 10 minutes.
    const takeover = await db
      .update(schema.alerts)
      .set({ sentAt: new Date() })
      .where(and(eq(schema.alerts.key, key), isNull(schema.alerts.deliveredAt), lt(schema.alerts.sentAt, new Date(Date.now() - STALE_CLAIM_MS))))
      .returning({ key: schema.alerts.key });
    if (!takeover.length) return "in_flight";
  }
  try {
    await sendEmail(sender(), { to, subject, text, html });
  } catch (e) {
    await db.delete(schema.alerts).where(and(eq(schema.alerts.key, key), isNull(schema.alerts.deliveredAt)));
    await setSetting("alerts:lastSend", { ok: false, at: new Date().toISOString(), error: (e as Error).message.slice(0, 200) }).catch(() => {});
    throw e;
  }
  await db.update(schema.alerts).set({ deliveredAt: new Date() }).where(eq(schema.alerts.key, key));
  await setSetting("alerts:lastSend", { ok: true, at: new Date().toISOString() }).catch(() => {});
  await log("system", "alert.sent", { key, to, subject }).catch(() => {});
  return "sent";
}

export async function alert(key: string, subject: string, text: string, html?: string): Promise<AlertResult> {
  const to = process.env.ALERT_TO;
  if (!to) throw new Error("ALERT_TO is not set");
  return alertOnce(`alert:${key}`, to, subject, text, html);
}

// System problems. Keyed per day by default so a persistent fault is reported once a day, not every run.
export async function opsAlert(key: string, subject: string, text: string, perHour = false) {
  const to = process.env.OPS_ALERT_TO ?? "jaiden@autoploy.us";
  const bucket = new Date().toISOString().slice(0, perHour ? 13 : 10);
  try {
    return ["sent", "paused"].includes(await alertOnce(`ops:${key}:${bucket}`, to, `[EBM OS] ${subject}`, text));
  } catch (e) {
    // Last resort: the logs. Railway keeps them and the outside monitor will also fire.
    console.error(`[ops-alert FAILED to send] ${subject}: ${text} :: ${(e as Error).message}`);
    return false;
  }
}
