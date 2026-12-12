"use server";

import { redirect } from "next/navigation";
import { isShareToken, resubscribe, unsubscribe } from "@glio/reports";
import { serverDb } from "@/lib/server-db";

/** The link itself is the permission to stop the emails; restarting them works only shortly after (ADR-077). */
export async function unsubscribeAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  if (!isShareToken(token)) redirect("/");
  await unsubscribe(serverDb(), token, "page");
  redirect(`/u/${token}?done=unsub`);
}

export async function resubscribeAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  if (!isShareToken(token)) redirect("/");
  const link = await resubscribe(serverDb(), token);
  redirect(link?.unsubscribed ? `/u/${token}?e=too_late` : `/u/${token}?done=resub`);
}
