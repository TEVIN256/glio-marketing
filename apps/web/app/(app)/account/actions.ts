"use server";

import { redirect } from "next/navigation";
import { accountDeletionBlockers, prepareAccountDeletion } from "@glio/sync";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { serverDb } from "@/lib/server-db";
import { deleteAuthUser } from "@/lib/supabase/admin";
import { requireUser } from "@/lib/supabase/server";
import { whatsappSender } from "@/lib/notify-run";
import { WHATSAPP_TEST_PARAMS, normalizeWhatsAppNumber } from "@/lib/whatsapp";

/**
 * Delete the signed-in person's own GLIO account (ADR-037): only themselves, only
 * after typing their email, and not while they are the only owner of a workspace.
 * Their memberships go with it; past actions keep their bare id ("former member").
 */
export async function deleteMyAccount(formData: FormData) {
  const { supabase, user } = await requireUser({ allowTwoStepSetup: true });
  if (!env.accountDeletionConfigured()) redirect("/account?e=not_configured");
  if (String(formData.get("confirm") ?? "").trim().toLowerCase() !== (user.email ?? "").toLowerCase()) redirect("/account?e=confirm");

  let failure: string | null = null;
  try {
    const db = serverDb();
    if ((await accountDeletionBlockers(db, user.id)).length > 0) throw Object.assign(new Error("Only owner"), { code: "SOLE_OWNER" });
    await prepareAccountDeletion(db, user.id);
    await deleteAuthUser(user.id);
    console.info(JSON.stringify({ event: "account_deleted" }));
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "account_delete_failed", code: d.code, error: d.message }));
    failure = d.code;
  }
  if (failure) redirect(`/account?e=${failure === "SOLE_OWNER" ? "sole_owner" : "delete"}&code=${encodeURIComponent(failure)}`);
  await supabase.auth.signOut().catch(() => {});
  redirect("/login?m=account_deleted");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Save which emails the signed-in person gets in each of their workspaces (approvals, daily alerts; ADR-063), and,
 * when WhatsApp is configured, where alerts also go on WhatsApp (ADR-071; the number is kept only in workspaces
 * where it's on). Only their own rows, in workspaces they belong to (RLS).
 */
export async function saveEmailSettings(formData: FormData) {
  const { supabase, user } = await requireUser();
  const ids = [...new Set(formData.getAll("ws").map(String))].filter((id) => UUID.test(id)).slice(0, 100);
  const whatsapp = env.whatsappConfigured();
  const anyWhatsApp = whatsapp && ids.some((ws) => formData.get(`whatsapp_${ws}`) === "on");
  const rawNumber = String(formData.get("whatsapp_number") ?? "").trim();
  const number = rawNumber ? normalizeWhatsAppNumber(rawNumber) : null;
  if ((rawNumber && !number) || (anyWhatsApp && !number)) redirect("/account?e=whatsapp_number#emails");
  for (const ws of ids) {
    const on = whatsapp && formData.get(`whatsapp_${ws}`) === "on";
    const { error } = await supabase.from("notification_settings").upsert(
      {
        workspace_id: ws, user_id: user.id, updated_at: new Date().toISOString(),
        approvals_email: formData.get(`approvals_${ws}`) === "on", alerts_email: formData.get(`alerts_${ws}`) === "on",
        ...(whatsapp ? { alerts_whatsapp: on, whatsapp_number: on ? number : null } : {}),
      },
      { onConflict: "workspace_id,user_id" },
    );
    if (error) redirect(`/account?e=emails&code=${encodeURIComponent(error.code ?? "UNKNOWN")}#emails`);
  }
  redirect("/account?em=saved#emails");
}

/**
 * Send the signed-in person a WhatsApp test message at their saved number (ADR-071), at most one a minute. The
 * number is read from their own setting row, never from the form.
 */
export async function sendWhatsAppTest() {
  const { supabase, user } = await requireUser();
  if (!env.whatsappConfigured()) redirect("/account#emails");
  const { data: rows } = await supabase.from("notification_settings").select("workspace_id, whatsapp_number")
    .eq("user_id", user.id).eq("alerts_whatsapp", true).not("whatsapp_number", "is", null).limit(1);
  const row = rows?.[0];
  if (!row) redirect("/account?e=wa_no_number#emails");
  let outcome = "sent";
  let code = "";
  try {
    const db = serverDb();
    // Atomic one-a-minute limit; only the server can set whatsapp_test_at.
    const [claimed] = await db.query(
      `update public.notification_settings set whatsapp_test_at = now()
       where workspace_id = $1 and user_id = $2 and alerts_whatsapp and whatsapp_number is not null
         and (whatsapp_test_at is null or whatsapp_test_at < now() - interval '1 minute')
       returning whatsapp_number`,
      [row.workspace_id, user.id],
    );
    if (!claimed) {
      outcome = "wait";
    } else {
      const [ws] = await db.query("select name from public.workspaces where id = $1", [row.workspace_id]);
      await whatsappSender()!.send({ to: claimed.whatsapp_number, params: WHATSAPP_TEST_PARAMS(ws?.name ?? "") });
      console.info(JSON.stringify({ event: "whatsapp_test_sent" }));
    }
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "whatsapp_test_failed", code: d.code }));
    outcome = "error";
    code = d.code;
  }
  redirect(outcome === "sent" ? "/account?wa=sent#emails"
    : outcome === "wait" ? "/account?e=wa_wait#emails" : `/account?e=wa_test&code=${encodeURIComponent(code)}#emails`);
}
