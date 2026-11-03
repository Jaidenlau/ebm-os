// Tick an entry off (or untick it). Keys: "item:<id>" for ours, "gcal:<id>" for his Google events,
// "feed:<key>" for anything in Coming up. Only stored in EBM OS; nothing is changed in Google.
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { verify } from "@/lib/crypto";
import { getDb, schema } from "@/db";
import { log } from "@/lib/activity";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (verify((await cookies()).get("ebm_session")?.value) !== "earl") return Response.json({ error: "not signed in" }, { status: 401 });
  const b = (await req.json()) as { key?: string; done?: boolean };
  const key = String(b.key ?? "");
  if (!/^(item|gcal|feed):[\w:.@-]{1,200}$/.test(key)) return Response.json({ error: "bad key" }, { status: 400 });
  const db = await getDb();
  if (b.done) await db.insert(schema.ticks).values({ key }).onConflictDoNothing();
  else await db.delete(schema.ticks).where(eq(schema.ticks.key, key));
  await log("earl", b.done ? "tick" : "untick", { key });
  return Response.json({ ok: true });
}
