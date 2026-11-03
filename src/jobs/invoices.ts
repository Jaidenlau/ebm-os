import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import * as xero from "@/connectors/xero";
import { getSetting, setSetting, withLease } from "@/lib/settings";
import { alert, opsAlert } from "@/lib/alerts";
import { norm, similarity, toUsd, ymdInZone, addDaysYmd } from "@/lib/verify";
import { env } from "@/lib/env";
import { log } from "@/lib/activity";
import { isOwnInvoice, routeFor } from "./hubdoc";

// An invoice one of Earl's companies SENT (to a customer) is income, not a bill to pay.
export const isSale = (inv: Pick<Inv, "source" | "vendor" | "billTo">) => inv.source === "email" && isOwnInvoice(inv.vendor) && !routeFor(inv.billTo);

// Money. Two independent nets so a big bill can't slip past:
//   1. every email is read by AI (ingest), with a rules-based second pass;
//   2. every new supplier bill in Xero (e.g. arriving via accounts@ -> Hubdoc) is polled.
// Big, urgent or final-notice bills raise an instant alert; everything appears in the brief.

type Inv = typeof schema.invoices.$inferSelect;
const OWED = new Set(["invoice", "bill", "payment_request", "reminder", "statement"]);

export function alertThresholdUsd() {
  return Number(process.env.INVOICE_ALERT_USD ?? 10_000);
}

// Alert reasons, weakest to strongest. A bill is alerted again only if it gets MORE urgent
// (e.g. a final notice for a bill first seen as a normal invoice). baseline/twin rows never alert.
export const REASON_RANK: Record<string, number> = { unreadable: 1, currency: 1, large: 2, due: 3, final: 4, twin: 9, baseline: 9, paid: 9, checked: 9, dismissed: 9 };
export const rankOf = (r: string | null | undefined) => (r ? REASON_RANK[r] ?? 0 : 0);

// Pure: does this bill deserve an instant alert, and why?
// It is considered while fresh: seen in an email in the last 48h, or read for the first time in the
// last 48h (a late read after an outage) when it arrived within the last 7 days.
export function shouldAlert(
  inv: Pick<Inv, "kind" | "usdApprox" | "finalNotice" | "dueDate" | "receivedAt" | "amount" | "currency"> & { createdAt?: Date; lastSeenAt?: Date | null },
  now = new Date(),
  watchingSince: Date | null = null,
): { yes: boolean; why: string } {
  if (!OWED.has(inv.kind)) return { yes: false, why: "not a request to pay" };
  if ((inv as { paidAt?: Date | null; dismissedAt?: Date | null }).paidAt || (inv as { dismissedAt?: Date | null }).dismissedAt) return { yes: false, why: "dealt with" };
  // Bills from before the system started watching (the first 30-day read) are history, not news.
  if (watchingSince && (inv.lastSeenAt ?? inv.receivedAt).getTime() < watchingSince.getTime()) return { yes: false, why: "before watching began" };
  const h48 = now.getTime() - 48 * 3600_000;
  const seen = (inv.lastSeenAt ?? inv.receivedAt).getTime();
  const lateRead = (inv.createdAt?.getTime() ?? 0) >= h48 && inv.receivedAt.getTime() >= now.getTime() - 7 * 86_400_000;
  if (seen < h48 && !lateRead) return { yes: false, why: "older than 48h" };
  if (inv.finalNotice) return { yes: true, why: "final" };
  const today = ymdInZone(now, env.timezone);
  if (inv.dueDate && inv.dueDate <= addDaysYmd(today, 3)) return { yes: true, why: "due" };
  if (inv.usdApprox != null && inv.usdApprox >= alertThresholdUsd()) return { yes: true, why: "large" };
  if (inv.amount == null) return { yes: true, why: "unreadable" };
  if (inv.usdApprox == null) return { yes: true, why: "currency" }; // can't tell how big it is: say so
  return { yes: false, why: "small and not urgent" };
}

const money = (n: number | null, c: string | null) => (n == null ? "an amount I couldn't read" : `${c ?? ""} ${n.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`.trim());
const shortDate = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));

export function alertText(inv: Inv, why = ""): { subject: string; text: string } {
  const due = inv.dueDate ? `, due ${shortDate(inv.dueDate)}` : "";
  const subject = `${inv.finalNotice ? "FINAL NOTICE: " : why === "due" ? "Bill due soon: " : "Bill: "}${inv.vendor}, ${money(inv.amount, inv.currency)}${due}`;
  const where = inv.source === "xero" ? `It was just added to ${inv.xeroTenant ?? "Xero"} in Xero.` : `It came in by email.`;
  const to = inv.entity ? ` It looks like it's for ${inv.entity}${inv.entityReason ? ` (${inv.entityReason})` : ""}.` : inv.billTo ? ` It's addressed to ${inv.billTo}.` : "";
  const check =
    why === "currency"
      ? " I couldn't tell which currency it is in, so please check the original."
      : inv.source === "email" && !inv.verified
        ? " I couldn't confirm the amount word for word, so please check the original."
        : "";
  const link = inv.sourceLink ? `\n\n${inv.sourceLink}` : "";
  return { subject, text: `${inv.vendor} has sent ${inv.kind === "statement" ? "a statement" : "a bill"} for ${money(inv.amount, inv.currency)}${due}. ${where}${to}${check}${link}` };
}

// Which company should this bill go to? Suggestion only, with the reason.
export async function suggestEntity(inv: Pick<Inv, "billTo" | "vendor" | "currency">, xeroBills?: { tenant: string; vendor: string }[]): Promise<{ entity: string | null; reason: string | null }> {
  const tenants = (await getSetting<xero.TenantInfo[]>("xero:tenants")) ?? [];
  const extra = JSON.parse(process.env.ENTITY_ALIASES ?? "[]") as { entity: string; aliases: string[] }[];
  const entities = [...tenants.map((t) => ({ entity: t.name, aliases: [t.name, t.legalName] })), ...extra];
  if (inv.billTo) {
    const b = norm(inv.billTo);
    for (const e of entities) if (e.aliases.some((a) => a && b.includes(norm(a)))) return { entity: e.entity, reason: `addressed to ${inv.billTo}` };
    for (const e of entities) if (e.aliases.some((a) => a && similarity(a, inv.billTo!) >= 0.75)) return { entity: e.entity, reason: `addressed to ${inv.billTo}` };
  }
  if (xeroBills) {
    const hits = new Set(xeroBills.filter((x) => similarity(x.vendor, inv.vendor) >= 0.8).map((x) => x.tenant));
    if (hits.size === 1) {
      const t = [...hits][0];
      return { entity: t, reason: `${inv.vendor} is already a supplier of ${t} in Xero` };
    }
  }
  return { entity: null, reason: null };
}

// Called after every ingest: route and alert on new email bills.
export async function processNewInvoices() {
  const db = await getDb();
  const fresh = await db.select().from(schema.invoices).where(and(isNull(schema.invoices.alertedAt), isNull(schema.invoices.entity), eq(schema.invoices.source, "email")));
  for (const inv of fresh) {
    const s = await suggestEntity(inv, (await getSetting<{ tenant: string; vendor: string }[]>("xero:vendors")) ?? undefined);
    if (s.entity) await db.update(schema.invoices).set({ entity: s.entity, entityReason: s.reason }).where(eq(schema.invoices.id, inv.id));
  }
  return alertPending();
}

// Bills that should have been alerted by now but weren't (used by the watchdog).
export async function overdueAlerts(olderThanMs = 10 * 60_000): Promise<number> {
  const cutoff = Date.now() - olderThanMs;
  const since = await watchingSince();
  return (await alertCandidates()).filter((inv) => {
    if (isSale(inv)) return false;
    const d = shouldAlert(inv, new Date(), since);
    return d.yes && rankOf(inv.alertedFor) < rankOf(d.why) && inv.createdAt.getTime() < cutoff && (inv.lastSeenAt ?? inv.receivedAt).getTime() < cutoff;
  }).length;
}

// When the system started watching this mailbox for real (set once, on the first run).
async function watchingSince(): Promise<Date | null> {
  const v = await getSetting<string>("alerts:watchingSince");
  if (v) return new Date(v);
  const now = new Date().toISOString();
  await setSetting("alerts:watchingSince", now);
  return new Date(now);
}

async function alertCandidates() {
  const db = await getDb();
  const since = new Date(Date.now() - 48 * 3600_000);
  return db.select().from(schema.invoices).where(or(gte(schema.invoices.lastSeenAt, since), gte(schema.invoices.receivedAt, since), gte(schema.invoices.createdAt, since)));
}

export async function alertPending(): Promise<number> {
  if (!process.env.ALERT_TO) return 0; // the watchdog reports a missing ALERT_TO as critical
  const run = await withLease("alerts", 3 * 60_000, async () => {
    const db = await getDb();
    let sent = 0;
    const since = await watchingSince();
    for (const inv of await alertCandidates()) {
      if (isSale(inv)) continue;
      const d = shouldAlert(inv, new Date(), since);
      if (!d.yes || rankOf(inv.alertedFor) >= rankOf(d.why)) continue;
      // Same bill already alerted through its Xero copy (or the other way round): don't say it twice.
      const twin = await findTwin(inv, inv.source === "email" ? "xero" : "email");
      if (twin && rankOf(twin.alertedFor) >= rankOf(d.why) && twin.alertedFor !== "baseline") {
        await db.update(schema.invoices).set({ alertedAt: new Date(), alertedFor: d.why }).where(eq(schema.invoices.id, inv.id));
        continue;
      }
      const { subject, text } = alertText(inv, d.why);
      let res: Awaited<ReturnType<typeof alert>>;
      try {
        res = await alert(`invoice:${inv.fingerprint}:${d.why}`, subject, text);
      } catch (e) {
        await opsAlert("alert-send-failed", "Could not send a bill alert", `${subject}\n${(e as Error).message}`, true);
        continue; // stays un-alerted, so the next run tries again
      }
      if (res === "in_flight") continue;
      if (res === "sent") sent++;
      await db.update(schema.invoices).set({ alertedAt: new Date(), alertedFor: d.why }).where(eq(schema.invoices.id, inv.id));
    }
    return sent;
  });
  return run.result ?? 0;
}

// The same bill seen twice (email and Xero, or two emails)? Strict on purpose: a monthly bill for the
// same amount is NOT the same bill. Numbers must agree when both have one; otherwise same currency,
// same amount and dates within 30 days.
export function sameBill(
  a: { vendor: string; amount: number | null; currency: string | null; invoiceNumber: string | null; issueDate: string | null; receivedAt: Date },
  b: { vendor: string; amount: number | null; currency: string | null; invoiceNumber: string | null; issueDate: string | null; receivedAt: Date },
): boolean {
  if (a.invoiceNumber && b.invoiceNumber) return norm(a.invoiceNumber).replace(/[^a-z0-9]/g, "") === norm(b.invoiceNumber).replace(/[^a-z0-9]/g, "") && similarity(a.vendor, b.vendor) >= 0.5;
  if (a.amount == null || b.amount == null || !a.currency || a.currency !== b.currency) return false;
  if (Math.abs(a.amount - b.amount) > Math.max(0.01, a.amount * 0.005)) return false;
  if (similarity(a.vendor, b.vendor) < 0.6) return false;
  const day = (x: typeof a) => (x.issueDate ? Date.parse(x.issueDate) : x.receivedAt.getTime());
  return Math.abs(day(a) - day(b)) <= 30 * 86_400_000;
}

async function findTwin(inv: Inv, source: "email" | "xero"): Promise<Inv | null> {
  const db = await getDb();
  const cands = await db.select().from(schema.invoices).where(and(eq(schema.invoices.source, source), gte(schema.invoices.receivedAt, new Date(inv.receivedAt.getTime() - 120 * 86_400_000))));
  return cands.find((c) => c.id !== inv.id && sameBill(c, inv)) ?? null;
}

// Net 2: new supplier bills in Xero. Production only (it owns the Xero key).
export async function pollXero() {
  if (!xero.isTokenOwner()) return { skipped: "not the Xero owner" };
  const run = await withLease("xero", 3 * 60_000, async () => {
    const db = await getDb();
    const tenants = (await getSetting<xero.TenantInfo[]>("xero:tenants")) ?? [];
    if (!tenants.length) await xero.syncTenants();
    const list = (await getSetting<xero.TenantInfo[]>("xero:tenants")) ?? [];
    const vendors: { tenant: string; vendor: string }[] = [];
    let added = 0;
    for (const t of list) {
      const key = `xero:poll:${t.tenantId}`;
      const last = await getSetting<number>(key);
      const firstRun = last == null; // first look at this company: record what's there, don't alert on history
      const since = new Date(last ?? Date.now() - 3 * 86_400_000);
      const runStart = Date.now();
      const bills = await xero.billsModifiedSince(t.tenantId, since);
      for (const b of bills) {
        vendors.push({ tenant: t.name, vendor: b.Contact.Name });
        if (!["DRAFT", "SUBMITTED", "AUTHORISED"].includes(b.Status)) continue;
        const amount = b.AmountDue ?? b.Total;
        const row = {
          id: randomUUID(),
          source: "xero",
          xeroInvoiceId: b.InvoiceID,
          xeroTenant: t.name,
          vendor: b.Contact.Name,
          amount,
          currency: b.CurrencyCode,
          usdApprox: toUsd(amount, b.CurrencyCode),
          invoiceNumber: b.InvoiceNumber || null,
          issueDate: b.DateString?.slice(0, 10) ?? null,
          dueDate: b.DueDateString?.slice(0, 10) ?? null,
          kind: "bill",
          verified: true,
          entity: t.name,
          entityReason: "it's in this company's Xero",
          confidence: 100,
          fingerprint: `xero:${b.InvoiceID}`,
          xeroMatch: { tenant: t.name, invoiceId: b.InvoiceID, status: b.Status, number: b.InvoiceNumber },
          status: "in_xero",
          receivedAt: new Date(),
        };
        // First look at this company: these bills were already there, so they are history, not news.
        if (firstRun) {
          (row as Record<string, unknown>).alertedAt = new Date();
          row.xeroMatch = { ...row.xeroMatch, baseline: true } as typeof row.xeroMatch;
        }
        // Already seen by email? Then link them and don't alert twice.
        const twin = await findEmailTwin({ ...row, amount: b.Total, receivedAt: row.receivedAt }); // Total: the email shows the full amount, not what's left to pay
        if (twin) {
          await db.update(schema.invoices).set({ xeroMatch: row.xeroMatch, status: "in_xero", entity: t.name, entityReason: "found in this company's Xero" }).where(eq(schema.invoices.id, twin.id));
          (row as Record<string, unknown>).alertedAt = new Date();
          (row as Record<string, unknown>).alertedFor = "twin";
        }
        if (firstRun) (row as Record<string, unknown>).alertedFor = "baseline";
        const ins = await db.insert(schema.invoices).values(row).onConflictDoNothing().returning({ id: schema.invoices.id });
        if (ins.length) added++;
      }
      await setSetting(key, runStart);
    }
    if (vendors.length) await setSetting("xero:vendors", vendors.slice(0, 5000));
    const alerted = await alertPending();
    if (added) await log("system", "xero.poll", { added, alerted });
    return { added, alerted };
  });
  return run.result ?? { skipped: "another poll is running" };
}

async function findEmailTwin(x: Parameters<typeof sameBill>[0]) {
  const db = await getDb();
  const cands = await db.select().from(schema.invoices).where(and(eq(schema.invoices.source, "email"), isNull(schema.invoices.xeroMatch), gte(schema.invoices.receivedAt, new Date(Date.now() - 120 * 86_400_000))));
  return cands.find((c) => sameBill(c, x)) ?? null;
}

// Daily: email bills older than 3 days that never showed up in Xero get flagged for the brief.
// Only a bill for a company whose Xero we can see can be "missing from Xero". Pioneer and personal bills,
// and EBM's own invoices to customers, are never in the connected Xero, so they are not flagged.
export function xeroCheckable(inv: Pick<Inv, "source" | "vendor" | "billTo">, tenantNames: Set<string>): boolean {
  if (isSale(inv)) return false;
  const r = routeFor(inv.billTo);
  return !!r && tenantNames.has(r.entity);
}

export async function reconcileWithXero() {
  if (!xero.isTokenOwner()) return { skipped: "not the Xero owner" };
  const db = await getDb();
  const cutoff = new Date(Date.now() - 3 * 86_400_000);
  const tenants = (await getSetting<xero.TenantInfo[]>("xero:tenants")) ?? [];
  const names = new Set(tenants.map((t) => t.name));
  // Undo earlier flags on bills that can't be checked.
  for (const inv of await db.select().from(schema.invoices).where(eq(schema.invoices.status, "not_in_xero"))) {
    if (!xeroCheckable(inv, names)) await db.update(schema.invoices).set({ status: "new" }).where(eq(schema.invoices.id, inv.id));
  }
  const open = (
    await db
      .select()
      .from(schema.invoices)
      .where(and(eq(schema.invoices.source, "email"), eq(schema.invoices.status, "new"), lte(schema.invoices.receivedAt, cutoff), inArray(schema.invoices.kind, ["invoice", "bill", "payment_request"])))
  ).filter((inv) => xeroCheckable(inv, names));
  if (!open.length) return { checked: 0, missing: 0 };
  const all: (xero.XeroInvoice & { tenant: string })[] = [];
  for (const t of tenants) (await xero.billsModifiedSince(t.tenantId, new Date(Date.now() - 150 * 86_400_000))).forEach((b) => all.push({ ...b, tenant: t.name }));
  let missing = 0;
  for (const inv of open) {
    const hit = all.find((b) =>
      sameBill(inv, { vendor: b.Contact.Name, amount: b.Total, currency: b.CurrencyCode, invoiceNumber: b.InvoiceNumber || null, issueDate: b.DateString?.slice(0, 10) ?? null, receivedAt: new Date() }),
    );
    if (hit) {
      await db.update(schema.invoices).set({ status: "in_xero", xeroMatch: { tenant: hit.tenant, invoiceId: hit.InvoiceID, status: hit.Status, number: hit.InvoiceNumber }, entity: hit.tenant, entityReason: "found in this company's Xero" }).where(eq(schema.invoices.id, inv.id));
    } else {
      await db.update(schema.invoices).set({ status: "not_in_xero" }).where(eq(schema.invoices.id, inv.id));
      missing++;
    }
  }
  return { checked: open.length, missing };
}

export async function recentInvoices(days = 14) {
  const db = await getDb();
  return db
    .select()
    .from(schema.invoices)
    .where(or(gte(schema.invoices.receivedAt, new Date(Date.now() - days * 86_400_000)), eq(schema.invoices.status, "not_in_xero")))
    .orderBy(schema.invoices.receivedAt);
}
