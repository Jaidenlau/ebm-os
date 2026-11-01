"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import { confirmItem, rejectItem, undoItem } from "@/jobs/confirm";
import { scanInbox } from "@/jobs/scan-inbox";

export async function confirmAction(formData: FormData) {
  await requireSession();
  await confirmItem(String(formData.get("id")));
  revalidatePath("/");
  revalidatePath("/calendar");
}

export async function rejectAction(formData: FormData) {
  await requireSession();
  await rejectItem(String(formData.get("id")));
  revalidatePath("/");
}

export async function undoAction(formData: FormData) {
  await requireSession();
  await undoItem(String(formData.get("id")));
  revalidatePath("/");
  revalidatePath("/calendar");
}

export async function scanNowAction() {
  await requireSession();
  await scanInbox({ max: 30 });
  revalidatePath("/");
}
