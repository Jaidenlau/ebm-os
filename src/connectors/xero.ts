import { env } from "@/lib/env";
import { readSecret, updateSecret, markOk, markError, saveConnection } from "./vault";

// Xero refresh tokens rotate on every refresh: the new one must be stored at once.
// We keep ONE token set per Xero login (connection id "xero:auth") and a tenant list.

type XeroSecret = { refresh_token: string };
const AUTH_ID = "xero:auth";
let inflight: Promise<string> | null = null;
let cached: { token: string; exp: number } | null = null;

export async function accessToken(): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  if (inflight) return inflight;
  inflight = (async () => {
    const s = await readSecret<XeroSecret>(AUTH_ID);
    const basic = Buffer.from(`${env.xeroClientId}:${env.xeroClientSecret}`).toString("base64");
    const res = await fetch("https://identity.xero.com/connect/token", {
      method: "POST",
      headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: s.refresh_token }),
    });
    const body = await res.json();
    if (!res.ok) {
      const msg = `${body.error}: ${body.error_description ?? ""}`;
      await markError(AUTH_ID, msg);
      throw new Error(`Xero token refresh failed: ${msg}`);
    }
    await updateSecret(AUTH_ID, { refresh_token: body.refresh_token });
    cached = { token: body.access_token, exp: Date.now() + body.expires_in * 1000 };
    await markOk(AUTH_ID);
    return body.access_token as string;
  })().finally(() => (inflight = null));
  return inflight;
}

export async function connectWithCode(code: string, redirectUri = "http://localhost") {
  const basic = Buffer.from(`${env.xeroClientId}:${env.xeroClientSecret}`).toString("base64");
  const res = await fetch("https://identity.xero.com/connect/token", {
    method: "POST",
    headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`${body.error}: ${body.error_description ?? ""}`);
  await saveConnection({ id: AUTH_ID, provider: "xero", label: "Xero login", secret: { refresh_token: body.refresh_token } });
  cached = { token: body.access_token, exp: Date.now() + body.expires_in * 1000 };
  return syncTenants();
}

export type Tenant = { tenantId: string; tenantName: string; tenantType: string };

export async function listTenants(): Promise<Tenant[]> {
  const token = await accessToken();
  const res = await fetch("https://api.xero.com/connections", { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Xero connections ${res.status}`);
  return (await res.json()) as Tenant[];
}

// Store each company as its own connection row so the dashboard can show them.
export async function syncTenants() {
  const tenants = await listTenants();
  for (const t of tenants) {
    await saveConnection({
      id: `xero:${t.tenantId}`,
      provider: "xero",
      label: t.tenantName,
      secret: { via: AUTH_ID },
      meta: { tenantId: t.tenantId, tenantType: t.tenantType },
    });
    await markOk(`xero:${t.tenantId}`);
  }
  return tenants;
}

async function x<T>(tenantId: string, path: string, params?: Record<string, string>): Promise<T> {
  const token = await accessToken();
  const url = new URL(`https://api.xero.com/api.xro/2.0/${path}`);
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, "xero-tenant-id": tenantId, accept: "application/json" } });
  if (!res.ok) throw new Error(`Xero ${res.status} ${path}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

export async function organisation(tenantId: string) {
  const r = await x<{ Organisations: { Name: string; BaseCurrency: string; CountryCode: string }[] }>(tenantId, "Organisation");
  return r.Organisations[0];
}

export async function invoices(tenantId: string, opts: { status?: string; type?: "ACCREC" | "ACCPAY"; page?: number } = {}) {
  const where: string[] = [];
  if (opts.status) where.push(`Status=="${opts.status}"`);
  if (opts.type) where.push(`Type=="${opts.type}"`);
  const r = await x<{ Invoices: XeroInvoice[] }>(tenantId, "Invoices", {
    ...(where.length ? { where: where.join("&&") } : {}),
    order: "DueDate ASC",
    page: String(opts.page ?? 1),
  });
  return r.Invoices;
}

export type XeroInvoice = {
  InvoiceID: string;
  InvoiceNumber: string;
  Type: "ACCREC" | "ACCPAY";
  Status: string;
  Contact: { Name: string };
  DateString: string;
  DueDateString: string;
  Total: number;
  AmountDue: number;
  CurrencyCode: string;
};
