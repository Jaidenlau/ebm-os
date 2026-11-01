import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { encrypt, decrypt } from "@/lib/crypto";

export type Provider = "google" | "xero" | "hhdm";

export type Connection = {
  id: string;
  provider: Provider;
  label: string;
  meta: Record<string, unknown>;
  lastOkAt: Date | null;
  lastError: string | null;
};

// Save or update a connection. `secret` is stored encrypted.
export async function saveConnection(input: {
  id: string;
  provider: Provider;
  label: string;
  secret: Record<string, unknown>;
  meta?: Record<string, unknown>;
}) {
  const db = await getDb();
  const row = {
    id: input.id,
    provider: input.provider,
    label: input.label,
    secret: encrypt(JSON.stringify(input.secret)),
    meta: input.meta ?? {},
    updatedAt: new Date(),
  };
  await db
    .insert(schema.connections)
    .values(row)
    .onConflictDoUpdate({ target: schema.connections.id, set: row });
}

export async function listConnections(provider?: Provider): Promise<Connection[]> {
  const db = await getDb();
  const rows = provider
    ? await db.select().from(schema.connections).where(eq(schema.connections.provider, provider))
    : await db.select().from(schema.connections);
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider as Provider,
    label: r.label,
    meta: r.meta,
    lastOkAt: r.lastOkAt,
    lastError: r.lastError,
  }));
}

export async function readSecret<T = Record<string, unknown>>(id: string): Promise<T> {
  const db = await getDb();
  const [row] = await db.select().from(schema.connections).where(eq(schema.connections.id, id));
  if (!row) throw new Error(`No connection ${id}`);
  return JSON.parse(decrypt(row.secret)) as T;
}

export async function updateSecret(id: string, patch: Record<string, unknown>) {
  const current = await readSecret(id);
  const db = await getDb();
  await db
    .update(schema.connections)
    .set({ secret: encrypt(JSON.stringify({ ...current, ...patch })), updatedAt: new Date() })
    .where(eq(schema.connections.id, id));
}

export async function markOk(id: string) {
  const db = await getDb();
  await db.update(schema.connections).set({ lastOkAt: new Date(), lastError: null }).where(eq(schema.connections.id, id));
}

export async function markError(id: string, error: string) {
  const db = await getDb();
  await db.update(schema.connections).set({ lastError: error.slice(0, 500) }).where(eq(schema.connections.id, id));
}
