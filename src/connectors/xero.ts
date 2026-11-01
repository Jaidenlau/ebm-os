import { env } from "@/lib/env";
import { readSecret, updateSecret, markOk, markError, saveConnection } from "./vault";
import { fetchRetry } from "./google";
import { setSetting } from "@/lib/settings";

// Xero refresh tokens rotate on every refresh: the new one must be stored at once, and only ONE
// place may ever hold and refresh it. That place is production (XERO_TOKEN_OWNER=true).
// Anywhere else (a laptop, a test run) refuses to touch the token, so two copies can never
// fight over it and lock Earl out of the Xero connection.

type XeroSecret = { refresh_token: string };
const AUTH_ID = "xero:auth";
let inflight: Promise<string> | null = null;
let cached: { token: string; exp: number } | null = null;

export class XeroNotOwnerError extends Error {}

export function isTokenOwner() {
  return process.env.XERO_TOKEN_OWNER === "true";
}

export async function accessToken(): Promise<string> {
  if (!isTokenOwner()) throw new XeroNotOwnerError("Xero is held by production only (XERO_TOKEN_OWNER is not set here).");
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  if (inflight) return inflight;
  inflight = (async () => {
    const s = await readSecret<XeroSecret>(AUTH_ID);
    const basic = Buffer.from(`${env.xeroClientId}:${env.xeroClientSecret}`).toString("base64");
    const res = await fetchRetry(
      "https://identity.xero.com/connect/token",
      {
        method: "POST",
        headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: s.refresh_token }),
      },
      "Xero token",
      3,
    );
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
  if (!isTokenOwner()) throw new XeroNotOwnerError("Connect Xero in production only.");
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
export type TenantInfo = { tenantId: string; name: string; legalName: string; baseCurrency: string };

export async function listTenants(): Promise<Tenant[]> {
  const token = await accessToken();
  const res = await fetchRetry("https://api.xero.com/connections", { headers: { authorization: `Bearer ${token}` } }, "Xero connections");
  if (!res.ok) throw new Error(`Xero connections ${res.status}`);
  return (await res.json()) as Tenant[];
}

// Store each company as its own connection row, and keep names for routing invoices.
export async function syncTenants() {
  const tenants = await listTenants();
  const info: TenantInfo[] = [];
  for (const t of tenants) {
    await saveConnection({ id: `xero:${t.tenantId}`, provider: "xero", label: t.tenantName, secret: { via: AUTH_ID }, meta: { tenantId: t.tenantId, tenantType: t.tenantType } });
    await markOk(`xero:${t.tenantId}`);
    try {
      const org = await organisation(t.tenantId);
      info.push({ tenantId: t.tenantId, name: org.Name, legalName: org.LegalName ?? org.Name, baseCurrency: org.BaseCurrency });
    } catch {
      info.push({ tenantId: t.tenantId, name: t.tenantName, legalName: t.tenantName, baseCurrency: "" });
    }
  }
  await setSetting("xero:tenants", info);
  return tenants;
}

async function x<T>(tenantId: string, path: string, params?: Record<string, string>, headers?: Record<string, string>): Promise<T> {
  const token = await accessToken();
  const url = new URL(`https://api.xero.com/api.xro/2.0/${path}`);
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v);
  const res = await fetchRetry(url.toString(), { headers: { authorization: `Bearer ${token}`, "xero-tenant-id": tenantId, accept: "application/json", ...(headers ?? {}) } }, `Xero ${path}`);
  if (res.status === 304) return {} as T;
  if (!res.ok) throw new Error(`Xero ${res.status} ${path}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

export async function organisation(tenantId: string) {
  const r = await x<{ Organisations: { Name: string; LegalName?: string; BaseCurrency: string; CountryCode: string }[] }>(tenantId, "Organisation");
  return r.Organisations[0];
}

export type XeroInvoice = {
  InvoiceID: string;
  InvoiceNumber: string;
  Reference?: string;
  Type: "ACCREC" | "ACCPAY";
  Status: string;
  Contact: { Name: string; ContactID?: string };
  DateString: string;
  DueDateString: string;
  Total: number;
  AmountDue: number;
  CurrencyCode: string;
  UpdatedDateUTC?: string;
};

export async function invoices(tenantId: string, opts: { status?: string; type?: "ACCREC" | "ACCPAY"; page?: number } = {}) {
  const where: string[] = [];
  if (opts.status) where.push(`Status=="${opts.status}"`);
  if (opts.type) where.push(`Type=="${opts.type}"`);
  const out: XeroInvoice[] = [];
  for (let page = opts.page ?? 1; ; page++) {
    const r = await x<{ Invoices?: XeroInvoice[] }>(tenantId, "Invoices", { ...(where.length ? { where: where.join("&&") } : {}), order: "DueDate ASC", page: String(page) });
    const got = r.Invoices ?? [];
    out.push(...got);
    if (got.length < 100 || opts.page) break;
  }
  return out;
}

// Supplier bills (any state but deleted/voided) changed since a given time.
export async function billsModifiedSince(tenantId: string, since: Date) {
  const out: XeroInvoice[] = [];
  for (let page = 1; page < 50; page++) {
    const r = await x<{ Invoices?: XeroInvoice[] }>(
      tenantId,
      "Invoices",
      { where: 'Type=="ACCPAY"', Statuses: "DRAFT,SUBMITTED,AUTHORISED,PAID", order: "UpdatedDateUTC DESC", page: String(page) },
      { "If-Modified-Since": since.toUTCString() },
    );
    const got = r.Invoices ?? [];
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
}
