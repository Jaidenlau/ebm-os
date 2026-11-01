import { env } from "@/lib/env";

// HH Data Management. Header `ApiKey`; most endpoints also need `AccountId`.
// JOTA Cadillac is a customer's account: never read it. Only EBM's own accounts are allowed.

export type HhdmAccount = { id: string; name: string; [k: string]: unknown };

const BLOCKED = /jota/i;

async function h<T>(path: string, accountId?: string): Promise<T> {
  const res = await fetch(`${env.hhdmBaseUrl}${path}`, {
    headers: { ApiKey: env.hhdmApiKey, accept: "application/json", ...(accountId ? { AccountId: accountId } : {}) },
  });
  if (!res.ok) throw new Error(`HHDM ${res.status} ${path}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

export async function accounts(): Promise<HhdmAccount[]> {
  const all = await h<HhdmAccount[]>("/Accounts/GetAll");
  return all.filter((a) => !BLOCKED.test(String(a.name)));
}

export function assertAllowed(account: HhdmAccount) {
  if (BLOCKED.test(String(account.name))) throw new Error(`Account ${account.name} is off limits`);
}

// Generic read for later features (events, cars, parts). Path per the Swagger at /swagger.
export async function read<T>(account: HhdmAccount, path: string): Promise<T> {
  assertAllowed(account);
  return h<T>(path, account.id);
}
