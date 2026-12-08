"use server";

import { redirect } from "next/navigation";
import { getDict } from "@/lib/i18n";
import { requireUser, type supabaseAsUser } from "@/lib/supabase/server";
import { MAX_AUTHENTICATORS, cleanCode, deviceName, verifiedAuthenticators } from "@/lib/two-step";

/** Two-step sign-in on the account page (ADR-058). Every action acts on the signed-in person's own factors only. */

type Supabase = Awaited<ReturnType<typeof supabaseAsUser>>;

export type SetupState =
  | { step: "start"; error?: "max" | "disabled" | "failed" }
  | { step: "scan"; factorId: string; qr: string; secret: string };

export type ConfirmState = { error?: "format" | "code" | "rate" | "failed" };

/** One audit entry per workspace the person belongs to, written under their own permissions. */
async function auditMine(supabase: Supabase, userId: string, action: string, metadata: Record<string, unknown>) {
  const { data: ms } = await supabase.from("memberships").select("workspace_id").eq("user_id", userId);
  if (!ms?.length) return;
  const { error } = await supabase.from("audit_log").insert(ms.map((m) => ({
    workspace_id: m.workspace_id, actor_kind: "user", actor_user_id: userId, action, entity_type: "user", entity_id: userId, metadata,
  })));
  if (error) console.error(JSON.stringify({ event: "two_step_audit_failed", code: error.code ?? null }));
}

/** Start adding an authenticator app: drops any half-finished setup, then returns the QR code and setup key to show once. */
export async function startTwoStepSetup(_prev: SetupState, formData: FormData): Promise<SetupState> {
  const { supabase, user } = await requireUser({ allowTwoStepSetup: true });
  const { t } = await getDict();
  const verified = verifiedAuthenticators(user.factors);
  if (verified.length >= MAX_AUTHENTICATORS) return { step: "start", error: "max" };

  const { data: list } = await supabase.auth.mfa.listFactors();
  for (const f of list?.all ?? []) {
    if (f.factor_type === "totp" && f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  let name = deviceName(formData.get("name"), t.twoStepDefaultDevice);
  if (verified.some((f) => f.friendly_name === name)) name = `${name.slice(0, 37)} ${verified.length + 1}`;

  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: name, issuer: "GLIO" });
  if (error || !data || data.type !== "totp") {
    console.error(JSON.stringify({ event: "two_step_enroll_failed", code: error?.code ?? null, status: error?.status ?? null }));
    return { step: "start", error: error?.code === "mfa_totp_enroll_not_enabled" ? "disabled" : "failed" };
  }
  return { step: "scan", factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

/** Confirm the new app with its first code. Turns two-step sign-in on (or adds the backup) and upgrades this session. */
export async function confirmTwoStepSetup(_prev: ConfirmState, formData: FormData): Promise<ConfirmState> {
  const code = cleanCode(formData.get("code"));
  if (!code) return { error: "format" };
  const factorId = String(formData.get("factorId") ?? "");
  const { supabase, user } = await requireUser({ allowTwoStepSetup: true });
  const pending = (user.factors ?? []).find((f) => f.id === factorId && f.factor_type === "totp" && f.status === "unverified");
  if (!pending) return { error: "failed" };

  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) {
    console.error(JSON.stringify({ event: "two_step_confirm_failed", code: error.code ?? null, status: error.status ?? null }));
    return { error: error.status === 429 ? "rate" : error.code === "mfa_verification_failed" ? "code" : "failed" };
  }
  const devices = verifiedAuthenticators(user.factors).length + 1;
  await auditMine(supabase, user.id, devices === 1 ? "member.two_step_on" : "member.two_step_device_added", { devices });
  console.info(JSON.stringify({ event: "two_step_enabled", devices }));
  redirect(`/account?ts=${devices === 1 ? "on" : "added"}#two-step`);
}

/** Remove one authenticator app after a current code from any of them. Removing the last turns two-step sign-in off. */
export async function removeTwoStepDevice(formData: FormData) {
  const factorId = String(formData.get("factorId") ?? "");
  const code = cleanCode(formData.get("code"));
  if (!code) redirect("/account?tse=format#two-step");
  const { supabase, user } = await requireUser({ allowTwoStepSetup: true });
  const devices = verifiedAuthenticators(user.factors);
  if (!devices.some((f) => f.id === factorId)) redirect("/account?tse=failed#two-step");

  let ok = false;
  for (const f of devices) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: f.id, code: code! });
    if (!error) { ok = true; break; }
    if (error.status === 429) redirect("/account?tse=rate#two-step");
  }
  if (!ok) redirect("/account?tse=code#two-step");

  if (devices.length === 1) {
    // A workspace requires two-step sign-in of this person: keep at least one device (ADR-059).
    const { data: requiredBy } = await supabase.rpc("two_step_requiring_workspaces");
    if (((requiredBy ?? []) as unknown[]).length) redirect("/account?tse=required#two-step");
  }
  const { error } = await supabase.auth.mfa.unenroll({ factorId });
  if (error) {
    console.error(JSON.stringify({ event: "two_step_remove_failed", code: error.code ?? null, status: error.status ?? null }));
    redirect("/account?tse=failed#two-step");
  }
  const left = devices.length - 1;
  await auditMine(supabase, user.id, left === 0 ? "member.two_step_off" : "member.two_step_device_removed", { devices: left });
  console.info(JSON.stringify({ event: "two_step_removed", devices: left }));
  redirect(`/account?ts=${left === 0 ? "off" : "removed"}#two-step`);
}
