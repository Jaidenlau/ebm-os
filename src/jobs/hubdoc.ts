import { and, eq, isNull, inArray, gte } from "drizzle-orm";
import { getDb, schema } from "@/db";
import * as google from "@/connectors/google";
import { norm } from "@/lib/verify";
import { getSetting } from "@/lib/settings";
import { opsAlert } from "@/lib/alerts";
import { log } from "@/lib/activity";

// Bills go to Hubdoc, which creates a draft bill in the right company's Xero. Today someone at EBM
// does this by hand. Rules:
// - only real bills (invoice / bill / payment_request) that arrived as an attachment, once each
// - the entity comes from the bill-to name; if it can't be told, the bill waits and the page says so
// - an entity with no Hubdoc address yet (EBM Australia) also waits
// - nothing is sent on its own until it is switched on (setting "hubdoc:on" = { since }), and then only
//   bills that arrived AFTER the switch-on: older ones were already entered by hand, and sending them
//   again would make duplicates. Earl can still send any single bill from the Bill Status page.

export type Route = { entity: string; address: string | null; aliases: string[] };

// Defaults from Earl (2 Nov 2026). Overridable in settings under "hubdoc:routes".
export const DEFAULT_ROUTES: Route[] = [
  { entity: "Pioneer Sport LLC", address: "pioneerllc.5b5b@app.hubdoc.com", aliases: ["pioneer sport llc", "pioneer sports llc", "pioneersport llc"] },
  { entity: "Pioneer Pte Ltd", address: "pioneerpte.1516@app.hubdoc.com", aliases: ["pioneer pte", "pioneer sport pte", "pioneer sports pte"] },
  { entity: "EBM Australia", address: null, aliases: ["ebm australia", "earl bamber motorsport australia", "ebm pty", "earl bamber motorsport pty", "bamber motorsport australia"] },
  { entity: "EBM Asia", address: "hubdoc.match.rx8c2cjm@app.hubdoc.com", aliases: ["ebm asia", "earl bamber motorsport pte", "earl bamber motorsport asia", "ebm pte", "earl bamber motorsport", "earl bamber motorsports", "ebm"] },
];

export async function routes(): Promise<Route[]> {
  return (await getSetting<Route[]>("hubdoc:routes")) ?? DEFAULT_ROUTES;
}

// Pure: which entity does this bill-to belong to? Longer, more specific aliases are listed first above,
// so "Earl Bamber Motorsport Pty Ltd" hits Australia before the generic "earl bamber motorsport".
export function routeFor(billTo: string | null | undefined, list: Route[] = DEFAULT_ROUTES): Route | null {
  if (!billTo) return null;
  const b = norm(billTo);
  for (const r of list) if (r.aliases.some((a) => b.includes(norm(a)))) return r;
  return null;
}

// An invoice ISSUED by one of Earl's companies is a sale, not a bill: it never goes to Hubdoc.
export function isOwnInvoice(vendor: string, list: Route[] = DEFAULT_ROUTES): boolean {
  const v = norm(vendor);
  return list.some((r) => r.aliases.some((a) => v.includes(norm(a)))) || /\bpioneer\b/.test(v) || /earl bamber/.test(v);
}

export async function forwardingSince(): Promise<Date | null> {
  const on = await getSetting<{ since: string }>("hubdoc:on");
  return on?.since ? new Date(on.since) : null;
}

const FORWARDABLE = ["invoice", "bill", "payment_request"];

export type ForwardResult = { sent: number; waiting: number; noAddress: number; failed: number; dryRun?: boolean };

export async function forwardBills(opts: { only?: string; force?: { id: string; entity: string } } = {}): Promise<ForwardResult> {
  const db = await getDb();
  const out: ForwardResult = { sent: 0, waiting: 0, noAddress: 0, failed: 0 };
  const sender = process.env.BRIEF_FROM;
  if (!sender) return out;
  const list = await routes();
  const on = await forwardingSince();
  if (!on && !opts.force) return out;
  const since = new Date(Math.max(Date.now() - 14 * 86_400_000, on?.getTime() ?? 0));
  const rows = opts.force
    ? await db.select().from(schema.invoices).where(eq(schema.invoices.id, opts.force.id))
    : await db
        .select()
        .from(schema.invoices)
        .where(and(eq(schema.invoices.source, "email"), isNull(schema.invoices.forwardedAt), isNull(schema.invoices.dismissedAt), inArray(schema.invoices.kind, FORWARDABLE), gte(schema.invoices.receivedAt, since)));

  for (const inv of rows) {
    if (opts.only && inv.id !== opts.only) continue;
    if (isOwnInvoice(inv.vendor, list) && !opts.force) {
      // Intercompany (EBM Australia billing EBM Asia) is a real bill for the receiving company; skip only
      // when the receiver isn't one of ours either.
      const r = routeFor(inv.billTo, list);
      if (!r || norm(inv.vendor).includes(norm(r.entity))) { out.waiting++; continue; }
    }
    const route = opts.force ? list.find((r) => r.entity === opts.force!.entity) ?? null : routeFor(inv.billTo, list);
    if (!route) { out.waiting++; continue; }
    if (!route.address) { out.noAddress++; continue; }
    try {
      const [mail] = await db.select().from(schema.emails).where(eq(schema.emails.id, inv.emailId ?? ""));
      if (!mail) throw new Error("original email not in the ledger");
      const docs = (mail.attachments ?? []).filter((a) => /\.(pdf|jpe?g|png|tiff?)$/i.test(a.name) || /^(application\/pdf|image\/)/.test(a.mime));
      if (!docs.length) {
        await db.update(schema.invoices).set({ forwardError: "no attachment to send; forward by hand" }).where(eq(schema.invoices.id, inv.id));
        out.waiting++;
        continue;
      }
      const files = [];
      for (const a of docs) files.push({ name: a.name, mime: a.mime, data: await google.getAttachment(mail.connectionId, mail.id, a.id) });
      await google.sendWithAttachments(sender, {
        to: route.address,
        subject: `Fwd: ${mail.subject}`,
        text: `Forwarded by EBM OS for ${route.entity}.\nFrom: ${mail.from}\nReceived: ${mail.receivedAt.toISOString().slice(0, 10)}\nVendor: ${inv.vendor}${inv.amount != null ? `\nAmount: ${inv.currency ?? ""} ${inv.amount}` : ""}${inv.invoiceNumber ? `\nInvoice: ${inv.invoiceNumber}` : ""}`,
        files,
      });
      await db.update(schema.invoices).set({ forwardedAt: new Date(), forwardedTo: route.entity, forwardError: null, entity: inv.entity ?? route.entity, entityReason: inv.entityReason ?? `bill-to matches ${route.entity}` }).where(eq(schema.invoices.id, inv.id));
      await log("system", "hubdoc.forward", { id: inv.id, vendor: inv.vendor, entity: route.entity });
      out.sent++;
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300);
      await db.update(schema.invoices).set({ forwardError: msg }).where(eq(schema.invoices.id, inv.id));
      await opsAlert("hubdoc-forward-failed", "Could not send a bill to Hubdoc", `${inv.vendor} ${inv.currency ?? ""} ${inv.amount ?? ""}\n${msg}`);
      out.failed++;
    }
  }
  return out;
}
