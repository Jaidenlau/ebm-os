"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import { removeItem, removeEmailItems, syncCalendar } from "@/jobs/calendar";
import { ingest } from "@/jobs/ingest";
import { processNewInvoices } from "@/jobs/invoices";

export async function removeItemAction(formData: FormData) {
  await requireSession();
  await removeItem(String(formData.get("id")));
  revalidatePath("/");
}

export async function removeEmailAction(formData: FormData) {
  await requireSession();
  await removeEmailItems(String(formData.get("emailId")));
  revalidatePath("/");
}

export async function checkNowAction() {
  await requireSession();
  // Each step on its own, so one failing never stops the others.
  for (const fn of [() => ingest({ budgetMs: 120_000 }), () => processNewInvoices(), () => syncCalendar()]) {
    await fn().catch((e) => console.error("[check-now]", (e as Error).message));
  }
  revalidatePath("/");
  revalidatePath("/money");
}

// What Earl did with a bill. Marking paid also stops any alert for it.
export async function billAction(id: string, action: "paid" | "checked" | "dismiss" | "unpaid") {
  await requireSession();
  const { getDb, schema } = await import("@/db");
  const { eq } = await import("drizzle-orm");
  const { log } = await import("@/lib/activity");
  const db = await getDb();
  const now = new Date();
  const set =
    action === "paid" ? { paidAt: now, status: "paid", alertedAt: now, alertedFor: "paid" }
    : action === "unpaid" ? { paidAt: null, status: "new" }
    : action === "checked" ? { checkedAt: now, alertedAt: now, alertedFor: "checked" }
    : { dismissedAt: now, alertedAt: now, alertedFor: "dismissed" };
  await db.update(schema.invoices).set(set).where(eq(schema.invoices.id, id));
  await log("earl", `bill.${action}`, { id });
  revalidatePath("/money");
}

// "Waiting on": Earl closes, reopens or adds a request.
export async function askAction(id: string, op: "done" | "drop" | "reopen" | "still_waiting") {
  await requireSession();
  const { setAskStatus } = await import("@/jobs/asks");
  await setAskStatus(id, op);
  revalidatePath("/waiting");
}

export async function askManyAction(ids: string[], op: "done") {
  await requireSession();
  const { setAskStatus } = await import("@/jobs/asks");
  for (const id of ids.slice(0, 100)) await setAskStatus(id, op);
  revalidatePath("/waiting");
}

export async function addAskAction(people: string[], what: string, due: string | null) {
  await requireSession();
  const { addAsk } = await import("@/jobs/asks");
  await addAsk({ people, what, due });
  revalidatePath("/waiting");
}

// Earl says which company a bill belongs to; it goes to that company's Hubdoc straight away.
export async function sendToHubdocAction(id: string, entity: string) {
  await requireSession();
  const { forwardBills } = await import("@/jobs/hubdoc");
  const r = await forwardBills({ force: { id, entity } });
  revalidatePath("/money");
  return r;
}
