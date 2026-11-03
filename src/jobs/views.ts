import { and, desc, gte, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { env } from "@/lib/env";
import { ymdInZone, addDaysYmd } from "@/lib/verify";

// Read-only queries for the dashboard.

export type Upcoming = typeof schema.scheduleItems.$inferSelect & {
  emailSubject: string;
  emailFrom: string;
  // Plain-English urgency, decided by date and kind, not by the AI:
  //   now:   today, or a deadline/payment within 3 days
  //   soon:  within 7 days
  //   later: everything else
  urgency: "now" | "soon" | "later";
  daysAway: number;
};

const URGENT_KINDS = new Set(["deadline"]);

export function urgencyOf(kind: string, startYmd: string, todayYmd: string): { urgency: Upcoming["urgency"]; daysAway: number } {
  const days = Math.round((Date.parse(startYmd) - Date.parse(todayYmd)) / 86_400_000);
  if (days <= 0) return { urgency: "now", daysAway: days };
  if (URGENT_KINDS.has(kind) && days <= 3) return { urgency: "now", daysAway: days };
  if (days <= 7) return { urgency: "soon", daysAway: days };
  return { urgency: "later", daysAway: days };
}

// Everything in his calendar from today on, soonest first. Past items drop off by themselves.
export async function upcoming(days = 120): Promise<Upcoming[]> {
  const db = await getDb();
  const z = env.timezone;
  const today = ymdInZone(new Date(), z);
  const from = new Date(Date.now() - 86_400_000);
  const to = new Date(Date.now() + days * 86_400_000);
  const items = await db
    .select()
    .from(schema.scheduleItems)
    .where(and(inArray(schema.scheduleItems.status, ["added", "duplicate", "new", "failed"]), gte(schema.scheduleItems.startAt, from)))
    .orderBy(schema.scheduleItems.startAt);
  const ids = [...new Set(items.map((i) => i.emailId))];
  const mails = ids.length ? await db.select().from(schema.emails).where(inArray(schema.emails.id, ids)) : [];
  const byId = new Map(mails.map((m) => [m.id, m]));
  return items
    .filter((i) => i.startAt <= to)
    .map((i) => {
      const startYmd = ymdInZone(i.startAt, i.timezone);
      const endYmd = i.endAt ? ymdInZone(i.endAt, i.allDay ? i.timezone : i.endTimezone ?? i.timezone) : startYmd;
      // A multi-day item that has started but not finished is still "now".
      const effective = startYmd < today && endYmd >= today ? today : startYmd;
      return {
        ...i,
        emailSubject: byId.get(i.emailId)?.subject ?? "",
        emailFrom: (byId.get(i.emailId)?.from ?? "").replace(/<.*>/, "").replace(/"/g, "").trim(),
        ...urgencyOf(i.kind, effective, today),
      };
    })
    .filter((i) => i.daysAway >= 0); // yesterday is gone; a multi-day item still running counts as today
}

export async function recentActivity(limit = 25) {
  const db = await getDb();
  return db.select().from(schema.activity).orderBy(desc(schema.activity.at)).limit(limit);
}
