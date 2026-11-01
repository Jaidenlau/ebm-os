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
