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
  await ingest({ budgetMs: 120_000 });
  await syncCalendar();
  await processNewInvoices();
  revalidatePath("/");
  revalidatePath("/money");
}
