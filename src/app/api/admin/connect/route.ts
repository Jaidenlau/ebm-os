// Admin only: store a connection in the vault without shell access to the server.
// POST { provider: "google"|"xero"|"hhdm", refresh?: string }  with  Authorization: Bearer <APP_PASSWORD>
import { timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { saveConnection, markOk } from "@/connectors/vault";
import * as google from "@/connectors/google";
import * as xero from "@/connectors/xero";
import * as hhdm from "@/connectors/hhdm";
import { getDb, schema } from "@/db";
import { eq } from "drizzle-orm";

function authed(req: Request) {
  const given = Buffer.from((req.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
  const want = Buffer.from(env.appPassword);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function POST(req: Request) {
  if (!authed(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json()) as { provider: string; refresh?: string };
  try {
    if (body.provider === "google") {
      if (!body.refresh) throw new Error("refresh required");
      const tmpId = `google:pending-${Date.now()}`;
      await saveConnection({ id: tmpId, provider: "google", label: "pending", secret: { refresh_token: body.refresh } });
      const me = await google.whoAmI(tmpId);
      const id = `google:${me.emailAddress.toLowerCase()}`;
      await saveConnection({ id, provider: "google", label: me.emailAddress, secret: { refresh_token: body.refresh } });
      await markOk(id);
      await (await getDb()).delete(schema.connections).where(eq(schema.connections.id, tmpId));
      return Response.json({ ok: true, connected: me.emailAddress });
    }
    if (body.provider === "xero") {
      if (!body.refresh) throw new Error("refresh required");
      await saveConnection({ id: "xero:auth", provider: "xero", label: "Xero login", secret: { refresh_token: body.refresh } });
      const tenants = await xero.syncTenants();
      return Response.json({ ok: true, connected: tenants.map((t) => t.tenantName) });
    }
    if (body.provider === "hhdm") {
      const accs = await hhdm.accounts();
      await saveConnection({ id: "hhdm", provider: "hhdm", label: "HH Data Management", secret: { via: "env" }, meta: { accounts: accs.map((a) => a.name) } });
      await markOk("hhdm");
      return Response.json({ ok: true, connected: accs.map((a) => a.name) });
    }
    if (body.provider === "purge") {
      const id = (body as { connection?: string }).connection ?? "";
      const db = await getDb();
      const a = await db.delete(schema.scheduleItems).where(eq(schema.scheduleItems.connectionId, id)).returning({ id: schema.scheduleItems.id });
      const b = await db.delete(schema.emails).where(eq(schema.emails.connectionId, id)).returning({ id: schema.emails.id });
      return Response.json({ ok: true, removedItems: a.length, removedEmails: b.length });
    }
    return Response.json({ error: "unknown provider" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
