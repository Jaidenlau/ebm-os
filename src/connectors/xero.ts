import { env } from "@/lib/env";
import { readSecret, updateSecret, markOk, markError, saveConnection } from "./vault";
import { fetchRetry } from "./google";
import { setSetting, withLease } from "@/lib/settings";

// Xero refresh tokens rotate on every refresh: the new one must be stored at once, and only ONE
// place may ever hold and refresh it. That place is production (XERO_TOKEN_OWNER=true).
// Anywhere else (a laptop, a test run) refuses to touch the token, so two copies can never
// fight over it and lock Earl out of the Xero connection.

type XeroSecret = { refresh_token: string; access_token?: string; exp?: number };
const AUTH_ID = "xero:auth";

// Shared across every bundle in this process (the scheduler and web requests can load separate copies
// of this module), so there is one cache and one refresh in flight per process.
const g = globalThis as unknown as { __xeroInflight?: Promise<string> | null; __xeroCached?: { token: string; exp: number } | null };

export class XeroNotOwnerError extends Error {}

// After a reconnect: forget any access token from the previous login.
export function resetXeroCache() {
  g.__xeroCached = null;
}

export function isTokenOwner() {
  return process.env.XERO_TOKEN_OWNER === "true";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The access token lives in the vault next to the refresh token, and refreshing happens under a
// database lock, so two processes (a deploy overlap, a web request and the scheduler) can never
// refresh at the same time with the same token and leave a dead one behind.
export async function accessToken(): Promise<string> {
  if (!isTokenOwner()) throw new XeroNotOwnerError("Xero is held by production only (XERO_TOKEN_OWNER is not set here).");
  const c = g.__xeroCached;
  if (c && c.exp > Date.now() + 60_000) return c.token;
  if (g.__xeroInflight) return g.__xeroInflight;
  g.__xeroInflight = (async () => {
    for (let i = 0; i < 40; i++) {
      const stored = await readSecret<XeroSecret>(AUTH_ID);
      if (stored.access_token && (stored.exp ?? 0) > Date.now() + 60_000) {
        g.__xeroCached = { token: stored.access_token, exp: stored.exp! };
        return stored.access_token;
      }
      const run = await withLease("xero-token", 60_000, async () => {
        const s = await readSecret<XeroSecret>(AUTH_ID); // re-read: another process may have just refreshed
        if (s.access_token && (s.exp ?? 0) > Date.now() + 60_000) return s.access_token;
        return refresh(s.refresh_token);
      });
      if (run.ran) return run.result!;
      await sleep(1_000); // another process is refreshing: wait for its token
    }
    throw new Error("Xero token: another process held the refresh lock for over 40 seconds");
  })().finally(() => (g.__xeroInflight = null));
  return g.__xeroInflight;
}

async function refresh(refreshToken: string): Promise<string> {
  const basic = Buffer.from(`${env.xeroClientId}:${env.xeroClientSecret}`).toString("base64");
  const res = await fetchRetry(
    "https://identity.xero.com/connect/token",
    {
      method: "POST",
      headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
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
  const exp = Date.now() + body.expires_in * 1000;
  // Store the new refresh token at once: the old one is now spent.
  await updateSecret(AUTH_ID, { refresh_token: body.refresh_token, access_token: body.access_token, exp });
  g.__xeroCached = { token: body.access_token, exp };
  await markOk(AUTH_ID);
  return body.access_token as string;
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
  const exp = Date.now() + body.expires_in * 1000;
  await saveConnection({ id: AUTH_ID, provider: "xero", label: "Xero login", secret: { refresh_token: body.refresh_token, access_token: body.access_token, exp } });
  g.__xeroCached = { token: body.access_token, exp };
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
