import { and, eq, gte, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { env } from "@/lib/env";
import { ymdInZone } from "@/lib/verify";
import { fleetStatus } from "./fleet";
import { isSale } from "./invoices";
import { routeFor } from "./hubdoc";
import { listEvents } from "./events";

// The numbers next to the menu items: how many things on each page need him. Red = urgent.
export async function navCounts() {
  const db = await getDb();
  const now = new Date();
  const today = ymdInZone(now, env.timezone);
  const out: Partial<Record<"confirm" | "team" | "expiry" | "events" | "bills", { n: number; red: boolean }>> = {};

  const triage = await db
    .select({ p: schema.emailTriage.priority })
    .from(schema.emailTriage)
    .where(and(eq(schema.emailTriage.status, "open"), inArray(schema.emailTriage.priority, ["P1", "P2"]), gte(schema.emailTriage.receivedAt, new Date(now.getTime() - 14 * 86_400_000))));
  out.confirm = { n: triage.length, red: triage.some((t) => t.p === "P1") };

  const asks = (await db.select({ due: schema.asks.dueDate, source: schema.asks.source }).from(schema.asks).where(eq(schema.asks.status, "waiting"))).filter((a) => a.source !== "expiry");
  const late = asks.filter((a) => a.due && a.due < today).length;
  out.team = { n: late || asks.length, red: late > 0 };

  const f = await fleetStatus(now).catch(() => null);
  if (f) {
    const cant = f.cars.filter((c) => c.state === "expired").length;
    const soon = f.cars.filter((c) => c.state === "due30").length;
    out.expiry = { n: cant || soon, red: cant > 0 };
  }

  const ev = (await listEvents().catch(() => [])).filter((e) => e.daysAway >= 0 && e.daysAway <= 60);
  out.events = { n: ev.filter((e) => e.blocked).length || 0, red: ev.some((e) => e.blocked) };

  const bills = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.source, "email"), isNull(schema.invoices.dismissedAt), isNull(schema.invoices.paidAt), isNull(schema.invoices.forwardedAt), gte(schema.invoices.receivedAt, new Date(now.getTime() - 14 * 86_400_000)), inArray(schema.invoices.kind, ["invoice", "bill", "payment_request", "reminder"])));
  const final = bills.filter((b) => b.finalNotice).length;
  const stuck = bills.filter((b) => !b.finalNotice && !isSale(b) && !routeFor(b.billTo)).length;
  out.bills = { n: final + stuck, red: final > 0 };
  return out;
}
