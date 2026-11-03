// Admin only (Authorization: Bearer <APP_PASSWORD>). Lets Autoploy operate production from the
// command line without shell access and without copying keys between machines.
import { timingSafeEqual } from "node:crypto";
import { and, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { env } from "@/lib/env";
import { saveConnection, markOk, listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import * as xero from "@/connectors/xero";
import * as hhdm from "@/connectors/hhdm";
import { getDb, schema } from "@/db";
import { ingest } from "@/jobs/ingest";
import { syncCalendar } from "@/jobs/calendar";
import { processNewInvoices, pollXero, reconcileWithXero } from "@/jobs/invoices";
import { checkHealth } from "@/jobs/watchdog";
import { buildBrief, briefText, sendBrief } from "@/jobs/brief";
import { getSetting, setSetting } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const maxDuration = 800;

function authed(req: Request) {
  const given = Buffer.from((req.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
  const want = Buffer.from(env.appPassword);
  return given.length === want.length && timingSafeEqual(given, want);
}

type Body = Record<string, unknown> & { provider?: string; action?: string };

export async function POST(req: Request) {
  if (!authed(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json()) as Body;
  const action = body.action ?? body.provider;
  try {
    const db = await getDb();
    switch (action) {
      case "google": {
        const refresh = String(body.refresh ?? "");
        if (!refresh) throw new Error("refresh required");
        const tmpId = `google:pending-${Date.now()}`;
        await saveConnection({ id: tmpId, provider: "google", label: "pending", secret: { refresh_token: refresh } });
        const me = await google.whoAmI(tmpId);
        const id = `google:${me.emailAddress.toLowerCase()}`;
        const meta: Record<string, unknown> = {};
        if (body.expiresAt) meta.expiresAt = String(body.expiresAt);
        if (body.role) meta.role = String(body.role);
        await saveConnection({ id, provider: "google", label: me.emailAddress, secret: { refresh_token: refresh }, meta });
        await markOk(id);
        await db.delete(schema.connections).where(eq(schema.connections.id, tmpId));
        return Response.json({ ok: true, connected: me.emailAddress });
      }
      case "set-meta": {
        const id = String(body.connection);
        const [row] = await db.select().from(schema.connections).where(eq(schema.connections.id, id));
        if (!row) throw new Error("no such connection");
        await db.update(schema.connections).set({ meta: { ...row.meta, ...(body.meta as object) } }).where(eq(schema.connections.id, id));
        return Response.json({ ok: true });
      }
      case "xero": {
        const refresh = String(body.refresh ?? "");
        if (!refresh) throw new Error("refresh required");
        await saveConnection({ id: "xero:auth", provider: "xero", label: "Xero login", secret: { refresh_token: refresh } });
        xero.resetXeroCache();
        const tenants = await xero.syncTenants();
        return Response.json({ ok: true, connected: tenants.map((t) => t.tenantName) });
      }
      case "hhdm": {
        const accs = await hhdm.accounts();
        await saveConnection({ id: "hhdm", provider: "hhdm", label: "HH Data Management", secret: { via: "env" }, meta: { accounts: accs.map((a) => a.name) } });
        await markOk("hhdm");
        return Response.json({ ok: true, connected: accs.map((a) => a.name) });
      }
      case "purge": {
        const id = String(body.connection ?? "");
        const a = await db.delete(schema.scheduleItems).where(eq(schema.scheduleItems.connectionId, id)).returning({ id: schema.scheduleItems.id });
        const e = await db.delete(schema.emails).where(eq(schema.emails.connectionId, id)).returning({ id: schema.emails.id });
        return Response.json({ ok: true, removedItems: a.length, removedEmails: e.length });
      }
      case "purge-orphan-activity": {
        // Activity rows that point at emails no longer in the ledger (e.g. a mailbox that was purged).
        const r = await db.execute(sql`delete from activity where detail ? 'emailId' and not exists (select 1 from emails where emails.id = activity.detail->>'emailId') returning id`);
        return Response.json({ ok: true, removed: r.rows.length });
      }
      case "reset-pipeline": {
        // Start the email pipeline from scratch (keeps connections, alerts history and settings like the calendar id).
        if (body.confirm !== "yes") throw new Error("confirm: yes required");
        await db.delete(schema.scheduleItems).where(notInArray(schema.scheduleItems.status, ["added", "to_remove"]));
        const kept = await db.select({ n: sql<number>`count(*)::int` }).from(schema.scheduleItems);
        await db.delete(schema.emails);
        await db.delete(schema.invoices).where(eq(schema.invoices.source, "email"));
        await db.execute(sql`delete from settings where key like 'wm:%'`);
        return Response.json({ ok: true, keptCalendarItems: kept[0].n });
      }
      case "ingest":
        return Response.json({ ok: true, report: await ingest({ dryRun: !!body.dryRun, budgetMs: Number(body.budgetMs ?? 600_000), windowQuery: body.windowQuery as string | undefined, onlyMessageId: body.messageId as string | undefined }) });
      case "calendar":
        return Response.json({ ok: true, result: await syncCalendar() });
      case "invoices":
        return Response.json({ ok: true, alerts: await processNewInvoices() });
      case "xero-poll":
        return Response.json({ ok: true, result: await pollXero() });
      case "xero-reconcile":
        return Response.json({ ok: true, result: await reconcileWithXero() });
      case "health":
        return Response.json(await checkHealth());
      case "brief":
        if (body.send) return Response.json({ ok: true, sent: !!(await sendBrief(String(body.to ?? process.env.BRIEF_TO), String(process.env.BRIEF_FROM), { force: !!body.force })) });
        return Response.json({ ok: true, text: briefText(await buildBrief()) });
      case "setting":
        if (body.value !== undefined) await setSetting(String(body.key), body.value);
        return Response.json({ ok: true, value: await getSetting(String(body.key)) });
      case "connections":
        return Response.json((await listConnections()).map((c) => ({ id: c.id, label: c.label, meta: c.meta, lastOkAt: c.lastOkAt, lastError: c.lastError })));
      case "stats": {
        const since = new Date(Date.now() - Number(body.hours ?? 24) * 3600_000);
        const emails = await db.select({ status: schema.emails.status, n: sql<number>`count(*)::int` }).from(schema.emails).groupBy(schema.emails.status);
        const items = await db.select({ status: schema.scheduleItems.status, n: sql<number>`count(*)::int` }).from(schema.scheduleItems).groupBy(schema.scheduleItems.status);
        const inv = await db.select({ source: schema.invoices.source, status: schema.invoices.status, n: sql<number>`count(*)::int` }).from(schema.invoices).groupBy(schema.invoices.source, schema.invoices.status);
        const recent = await db.select({ n: sql<number>`count(*)::int` }).from(schema.emails).where(gte(schema.emails.receivedAt, since));
        return Response.json({ emails, items, invoices: inv, receivedInWindow: recent[0].n });
      }
      case "items": {
        const rows = await db.select().from(schema.scheduleItems).where(body.status ? eq(schema.scheduleItems.status, String(body.status)) : undefined).orderBy(schema.scheduleItems.startAt).limit(Number(body.limit ?? 300));
        return Response.json(rows.map((r) => ({ title: r.title, kind: r.kind, start: r.startAt, end: r.endAt, allDay: r.allDay, tz: r.timezone, conf: r.confidence, status: r.status, quote: r.sourceQuote.slice(0, 100), date: r.dateQuote?.slice(0, 40), src: r.sourceName.slice(0, 50), dup: r.duplicateOf, err: r.lastError })));
      }
      case "invoice-list": {
        const rows = await db.select().from(schema.invoices).orderBy(schema.invoices.receivedAt).limit(Number(body.limit ?? 300));
        return Response.json(rows.map((r) => ({ id: r.id, created: r.createdAt, emailId: r.emailId, source: r.source, vendor: r.vendor, amount: r.amount, currency: r.currency, usd: r.usdApprox && Math.round(r.usdApprox), due: r.dueDate, billTo: r.billTo, entity: r.entity, kind: r.kind, verified: r.verified, status: r.status, alerted: !!r.alertedAt, received: r.receivedAt, quote: r.quote?.slice(0, 60) })));
      }
      case "reread": {
        // Read these emails again from scratch (e.g. after a better reader). Dates not yet in the
        // calendar are cleared first so nothing is doubled; bills keep their alert history by fingerprint.
        const ids = (body.emailIds as string[]) ?? [];
        if (!ids.length) throw new Error("emailIds required");
        await db.delete(schema.scheduleItems).where(and(inArray(schema.scheduleItems.emailId, ids), eq(schema.scheduleItems.status, "new")));
        await db.delete(schema.invoices).where(and(inArray(schema.invoices.emailId, ids), eq(schema.invoices.source, "email")));
        const r = await db.update(schema.emails).set({ status: "retry", attempts: 0 }).where(inArray(schema.emails.id, ids)).returning({ id: schema.emails.id });
        return Response.json({ ok: true, reread: r.length });
      }
      case "emails-with-items": {
        const rows = await db.execute(sql`select email_id, count(*)::int n from schedule_items group by email_id having count(*) >= ${Number(body.min ?? 5)}`);
        return Response.json(rows.rows);
      }
      case "alerts-sent": {
        const rows = await db.select().from(schema.alerts).orderBy(schema.alerts.sentAt).limit(Number(body.limit ?? 100));
        return Response.json(rows.map((r) => ({ key: r.key, subject: r.subject, to: r.to, claimed: r.sentAt, delivered: r.deliveredAt })));
      }
      case "hubdoc": {
        const { forwardBills, routes, routeFor } = await import("@/jobs/hubdoc");
        if (body.preview) {
          const list = await routes();
          const rows = await db.select().from(schema.invoices).where(and(eq(schema.invoices.source, "email"), gte(schema.invoices.receivedAt, new Date(Date.now() - 14 * 86_400_000))));
          return Response.json(rows.filter((r) => ["invoice", "bill", "payment_request"].includes(r.kind)).map((r) => ({ id: r.id, received: r.receivedAt, emailId: r.emailId, vendor: r.vendor, amount: r.amount, currency: r.currency, billTo: r.billTo, route: routeFor(r.billTo, list)?.entity ?? null, forwarded: r.forwardedTo, err: r.forwardError })));
        }
        if (body.on === true) await setSetting("hubdoc:on", { since: new Date().toISOString() });
        if (body.on === false) await setSetting("hubdoc:on", null);
        if (body.on !== undefined) return Response.json({ ok: true, on: await getSetting("hubdoc:on") });
        return Response.json({ ok: true, result: await forwardBills(body.force ? { force: body.force as { id: string; entity: string } } : {}) });
      }
      case "asks": {
        // Read Earl's sent email for requests to the team, then check for answers.
        const { scanSent, markReplies } = await import("@/jobs/asks");
        const sent = await scanSent({ budgetMs: Number(body.budgetMs ?? 600_000), windowQuery: body.windowQuery as string | undefined });
        return Response.json({ ok: true, sent, answered: await markReplies() });
      }
      case "asks-list": {
        const rows = await db.select().from(schema.asks).orderBy(schema.asks.askedAt).limit(Number(body.limit ?? 300));
        return Response.json(rows.map((r) => ({ id: r.id, person: r.person, people: r.people, what: r.what, due: r.dueDate, asked: r.askedAt, status: r.status, replied: r.repliedAt, replyFrom: r.replyFrom, chased: r.chaseCount, fwd: r.fromForward, subject: r.subject?.slice(0, 60), quote: r.quote?.slice(0, 80) })));
      }
      case "asks-reset": {
        // Read the sent mail again from scratch (e.g. after a better reader). Hand-added requests and
        // anything Earl already closed are kept.
        if (body.confirm !== "yes") throw new Error("confirm: yes required");
        const a = await db.delete(schema.asks).where(and(eq(schema.asks.source, "email"), inArray(schema.asks.status, ["waiting", "replied"]))).returning({ id: schema.asks.id });
        const m = await db.delete(schema.sentMail).returning({ id: schema.sentMail.id });
        await db.execute(sql`delete from settings where key like 'wm-sent:%'`);
        return Response.json({ ok: true, removedAsks: a.length, removedLedger: m.length });
      }
      case "triage": {
        const { triageNew, closeReplied } = await import("@/jobs/triage");
        return Response.json({ ok: true, triaged: await triageNew({ budgetMs: Number(body.budgetMs ?? 600_000), max: Number(body.max ?? 200), hours: body.hours ? Number(body.hours) : undefined }), answered: await closeReplied() });
      }
      case "triage-list": {
        const rows = await db.select().from(schema.emailTriage).where(body.priority ? eq(schema.emailTriage.priority, String(body.priority)) : undefined).orderBy(schema.emailTriage.receivedAt).limit(Number(body.limit ?? 300));
        return Response.json(rows.map((r) => ({ p: r.priority, me: r.needsYou, status: r.status, why: r.why, from: r.from.slice(0, 50), subject: r.subject.slice(0, 60), due: r.dueDate, actions: r.actions.map((a) => a.label + (a.who ? ` [${a.who}]` : "")), src: r.source, at: r.receivedAt })));
      }
      case "fleet": {
        const { syncFleet, fleetStatus } = await import("@/jobs/fleet");
        if (body.sheet) await setSetting("fleet:sheet", String(body.sheet));
        const r = await syncFleet();
        const f = await fleetStatus();
        return Response.json({ ok: true, r, issues: f?.issues, problems: f?.problems });
      }
      case "requeue-failed": {
        // Give emails that failed 3 times a fresh set of tries (e.g. after fixing whatever broke them).
        const r = await db.update(schema.emails).set({ status: "retry", attempts: 0 }).where(eq(schema.emails.status, "failed")).returning({ id: schema.emails.id });
        return Response.json({ ok: true, requeued: r.length });
      }
      case "failed-emails": {
        const rows = await db.select().from(schema.emails).where(and(eq(schema.emails.status, String(body.status ?? "failed")))).limit(100);
        return Response.json(rows.map((r) => ({ id: r.id, subject: r.subject, from: r.from, attempts: r.attempts, error: r.error })));
      }
      case "xero-get": {
        // Read-only window into Xero for development (production holds the key).
        const path = String(body.path ?? "");
        if (!/^(Invoices|Organisation|Contacts)$/.test(path)) throw new Error("path not allowed");
        const tenants = (await getSetting<xero.TenantInfo[]>("xero:tenants")) ?? [];
        const t = tenants.find((x) => x.name === body.tenant) ?? tenants[0];
        if (path === "Invoices") return Response.json(await xero.invoices(t.tenantId, { type: "ACCPAY", status: body.status as string | undefined }));
        if (path === "Organisation") return Response.json(await xero.organisation(t.tenantId));
        return Response.json({ error: "not implemented" });
      }
      default:
        return Response.json({ error: `unknown action ${action}` }, { status: 400 });
    }
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
