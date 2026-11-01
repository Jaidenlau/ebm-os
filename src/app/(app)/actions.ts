"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import { confirmItem, rejectItem, undoItem, confirmEmail, rejectEmail } from "@/jobs/confirm";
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

export async function confirmEmailAction(formData: FormData) {
  await requireSession();
  await confirmEmail(String(formData.get("emailId")));
  revalidatePath("/");
  revalidatePath("/calendar");
}

export async function rejectEmailAction(formData: FormData) {
  await requireSession();
  await rejectEmail(String(formData.get("emailId")));
  revalidatePath("/");
}
