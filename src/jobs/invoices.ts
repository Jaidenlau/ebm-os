import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/db";
import * as xero from "@/connectors/xero";
import { getSetting, setSetting, withLease } from "@/lib/settings";
import { alert, opsAlert } from "@/lib/alerts";
import { norm, similarity, toUsd, ymdInZone, addDaysYmd } from "@/lib/verify";
import { env } from "@/lib/env";
import { log } from "@/lib/activity";

// Money. Two independent nets so a big bill can't slip past:
//   1. every email is read by AI (ingest), with a rules-based second pass;
//   2. every new supplier bill in Xero (e.g. arriving via accounts@ -> Hubdoc) is polled.
// Big, urgent or final-notice bills raise an instant alert; everything appears in the brief.

type Inv = typeof schema.invoices.$inferSelect;
const OWED = new Set(["invoice", "bill", "payment_request", "reminder", "statement"]);

export function alertThresholdUsd() {
  return Number(process.env.INVOICE_ALERT_USD ?? 10_000);
}

// Pure: does this bill deserve an instant alert?
export function shouldAlert(inv: Pick<Inv, "kind" | "usdApprox" | "finalNotice" | "dueDate" | "receivedAt" | "amount">, now = new Date()): { yes: boolean; why: string } {
  if (!OWED.has(inv.kind)) return { yes: false, why: "not a request to pay" };
  if (inv.receivedAt.getTime() < now.getTime() - 48 * 3600_000) return { yes: false, why: "older than 48h" };
  if (inv.finalNotice) return { yes: true, why: "final notice" };
  if (inv.usdApprox != null && inv.usdApprox >= alertThresholdUsd()) return { yes: true, why: "large amount" };
  const today = ymdInZone(now, env.timezone);
  if (inv.dueDate && inv.dueDate <= addDaysYmd(today, 3)) return { yes: true, why: "due within 3 days" };
  if (inv.amount == null) return { yes: true, why: "amount could not be read" };
  return { yes: false, why: "small and not urgent" };
}

const money = (n: number | null, c: string | null) => (n == null ? "an amount I couldn't read" : `${c ?? ""} ${n.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`.trim());
const shortDate = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));

export function alertText(inv: Inv): { subject: string; text: string } {
  const due = inv.dueDate ? `, due ${shortDate(inv.dueDate)}` : "";
  const subject = `${inv.finalNotice ? "FINAL NOTICE: " : "Bill: "}${inv.vendor}, ${money(inv.amount, inv.currency)}${due}`;
  const where = inv.source === "xero" ? `It was just added to ${inv.xeroTenant ?? "Xero"} in Xero.` : `It came in by email.`;
  const to = inv.entity ? ` It looks like it's for ${inv.entity}${inv.entityReason ? ` (${inv.entityReason})` : ""}.` : inv.billTo ? ` It's addressed to ${inv.billTo}.` : "";
  const check = inv.source === "email" && !inv.verified ? " I couldn't confirm the amount word for word, so please check the original." : "";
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

export async function alertPending() {
  if (!process.env.ALERT_TO) return 0;
  const db = await getDb();
  const since = new Date(Date.now() - 48 * 3600_000);
  const list = await db.select().from(schema.invoices).where(and(isNull(schema.invoices.alertedAt), gte(schema.invoices.receivedAt, since)));
  let sent = 0;
  for (const inv of list) {
    const d = shouldAlert(inv);
    if (!d.yes) continue;
    const { subject, text } = alertText(inv);
    try {
      await alert(`invoice:${inv.fingerprint}`, subject, text);
      sent++;
    } catch (e) {
      await opsAlert("alert-send-failed", "Could not send a bill alert", `${subject}\n${(e as Error).message}`, true);
      continue;
    }
    await db.update(schema.invoices).set({ alertedAt: new Date() }).where(eq(schema.invoices.id, inv.id));
  }
  return sent;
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
        const twin = await findEmailTwin(row.vendor, amount, row.invoiceNumber);
        if (twin) {
          await db.update(schema.invoices).set({ xeroMatch: row.xeroMatch, status: "in_xero", entity: t.name, entityReason: "found in this company's Xero" }).where(eq(schema.invoices.id, twin.id));
          (row as Record<string, unknown>).alertedAt = new Date();
        }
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

async function findEmailTwin(vendor: string, amount: number, number: string | null) {
  const db = await getDb();
  const cands = await db.select().from(schema.invoices).where(and(eq(schema.invoices.source, "email"), gte(schema.invoices.receivedAt, new Date(Date.now() - 120 * 86_400_000))));
  return (
    cands.find((c) => number && c.invoiceNumber && norm(c.invoiceNumber) === norm(number) && similarity(c.vendor, vendor) >= 0.5) ??
    cands.find((c) => c.amount != null && Math.abs(c.amount - amount) <= Math.max(0.01, amount * 0.01) && similarity(c.vendor, vendor) >= 0.6) ??
    null
  );
}

// Daily: email bills older than 3 days that never showed up in Xero get flagged for the brief.
export async function reconcileWithXero() {
  if (!xero.isTokenOwner()) return { skipped: "not the Xero owner" };
  const db = await getDb();
  const cutoff = new Date(Date.now() - 3 * 86_400_000);
  const open = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.source, "email"), eq(schema.invoices.status, "new"), lte(schema.invoices.receivedAt, cutoff), inArray(schema.invoices.kind, ["invoice", "bill", "payment_request"])));
  if (!open.length) return { checked: 0, missing: 0 };
  const tenants = (await getSetting<xero.TenantInfo[]>("xero:tenants")) ?? [];
  const all: (xero.XeroInvoice & { tenant: string })[] = [];
  for (const t of tenants) (await xero.billsModifiedSince(t.tenantId, new Date(Date.now() - 150 * 86_400_000))).forEach((b) => all.push({ ...b, tenant: t.name }));
  let missing = 0;
  for (const inv of open) {
    const hit =
      all.find((b) => inv.invoiceNumber && b.InvoiceNumber && norm(b.InvoiceNumber) === norm(inv.invoiceNumber) && similarity(b.Contact.Name, inv.vendor) >= 0.5) ??
      all.find((b) => inv.amount != null && Math.abs(b.Total - inv.amount) <= Math.max(0.01, inv.amount * 0.01) && similarity(b.Contact.Name, inv.vendor) >= 0.6);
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
