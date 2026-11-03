"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import { removeItem, removeEmailItems, syncCalendar } from "@/jobs/calendar";
import { ingest } from "@/jobs/ingest";
import { processNewInvoices } from "@/jobs/invoices";

export async function removeItemAction(formData: FormData) {
  await requireSession();
  await removeItem(String(formData.get("id")));
  revalidatePath("/", "layout");
}

export async function removeEmailAction(formData: FormData) {
  await requireSession();
  await removeEmailItems(String(formData.get("emailId")));
  revalidatePath("/", "layout");
}

export async function checkNowAction() {
  await requireSession();
  // Each step on its own, so one failing never stops the others.
  for (const fn of [() => ingest({ budgetMs: 120_000 }), () => processNewInvoices(), () => syncCalendar()]) {
    await fn().catch((e) => console.error("[check-now]", (e as Error).message));
  }
  revalidatePath("/", "layout");
  revalidatePath("/", "layout");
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
  revalidatePath("/", "layout");
}

// "Waiting on": Earl closes, reopens or adds a request.
export async function askAction(id: string, op: "done" | "drop" | "reopen" | "still_waiting") {
  await requireSession();
  const { setAskStatus } = await import("@/jobs/asks");
  await setAskStatus(id, op);
  revalidatePath("/", "layout");
}

export async function askManyAction(ids: string[], op: "done") {
  await requireSession();
  const { setAskStatus } = await import("@/jobs/asks");
  for (const id of ids.slice(0, 100)) await setAskStatus(id, op);
  revalidatePath("/", "layout");
}

export async function addAskAction(people: string[], what: string, due: string | null) {
  await requireSession();
  const { addAsk } = await import("@/jobs/asks");
  await addAsk({ people, what, due });
  revalidatePath("/", "layout");
}

export async function chaseAction(ids: string[]) {
  await requireSession();
  const { markChased } = await import("@/jobs/asks");
  await markChased(ids.slice(0, 200));
  revalidatePath("/", "layout");
}

export async function staffPhoneAction(email: string, name: string, phone: string) {
  await requireSession();
  const { setStaffPhone } = await import("@/jobs/asks");
  await setStaffPhone(email, name, phone);
  revalidatePath("/", "layout");
}

export async function reassignAction(ids: string[], email: string) {
  await requireSession();
  const { reassign } = await import("@/jobs/asks");
  await reassign(ids.slice(0, 200), email);
  revalidatePath("/", "layout");
}

export async function renewalOwnerAction(email: string) {
  await requireSession();
  const { setRenewalOwner } = await import("@/jobs/fleet");
  await setRenewalOwner(email);
  revalidatePath("/", "layout");
}

export async function saveEventAction(input: import("@/jobs/events").EventInput) {
  await requireSession();
  const { saveEvent } = await import("@/jobs/events");
  const id = await saveEvent(input);
  revalidatePath("/", "layout");
  return id;
}

export async function cancelEventAction(id: string) {
  await requireSession();
  const { deleteEvent } = await import("@/jobs/events");
  await deleteEvent(id);
  revalidatePath("/", "layout");
}

export async function whereAction(zone: string) {
  await requireSession();
  const { setWhereaboutsManual } = await import("@/jobs/location");
  await setWhereaboutsManual(zone);
  revalidatePath("/", "layout");
}

// "Needs you": close, dismiss or reopen an email; draft a reply or a hand-over; put its deadline in the calendar.
export async function needsAction(id: string, status: "done" | "dismissed" | "open") {
  await requireSession();
  const { setTriageStatus } = await import("@/jobs/triage");
  await setTriageStatus(id, status);
  revalidatePath("/", "layout");
}

export async function draftAction(id: string, delegateTo: string | null, intent: string | null) {
  await requireSession();
  const { draftFor } = await import("@/jobs/triage");
  try {
    return await draftFor(id, { delegateTo, intent: intent?.slice(0, 500) ?? null });
  } catch (e) {
    const { isAiServiceError } = await import("@/lib/ai-errors");
    throw new Error(isAiServiceError(e) ? "The AI is unavailable right now. Try again in a few minutes." : "Couldn't write the draft. Try again.");
  }
}

export async function needsCalendarAction(id: string) {
  await requireSession();
  const { addDueToCalendar } = await import("@/jobs/triage");
  const d = await addDueToCalendar(id);
  revalidatePath("/", "layout");
  return d;
}

// Earl says which company a bill belongs to; it goes to that company's Hubdoc straight away.
export async function sendToHubdocAction(id: string, entity: string) {
  await requireSession();
  const { forwardBills } = await import("@/jobs/hubdoc");
  const r = await forwardBills({ force: { id, entity } });
  revalidatePath("/", "layout");
  return r;
}
