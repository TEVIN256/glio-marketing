"use server";

import { redirect } from "next/navigation";
import { ITEM_STATUSES, type OnboardingTemplate, TEMPLATES, WAITING_ON, startOnboarding } from "@glio/sync";
import { clientAccess } from "@/lib/authz";
import { describeError } from "@/lib/errors";
import { runOnboardingChecks } from "@/lib/onboarding";
import { serverDb } from "@/lib/server-db";

/** Owners/managers only (RLS enforces the same); the checklist is GLIO-internal (ADR-049). */
async function manager(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}/onboarding`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);
  return { ws, client, base, access };
}

/** Start onboarding from a template (or switch template: rows already filled in keep their values). */
export async function startOnboardingAction(formData: FormData) {
  const { ws, client, base, access } = await manager(formData);
  const template = String(formData.get("template")) as OnboardingTemplate;
  if (!TEMPLATES.includes(template)) redirect(`${base}?e=template`);
  try {
    await startOnboarding(serverDb(), {
      workspaceId: ws, clientId: client, template, storeUrl: String(formData.get("store_url") ?? ""), userId: access.user.id,
    });
  } catch (err) {
    const code = (err as { code?: string }).code;
    redirect(`${base}?e=${code === "ONBOARDING_BAD_URL" ? "url" : "save"}`);
  }
  // First automatic check right away (data GLIO holds + the store page).
  await runOnboardingChecks(serverDb(), client).catch(() => null);
  redirect(base);
}

/** Save one row as a person set it (status_source 'manual'); the automatic checks won't override it. */
export async function saveOnboardingItem(formData: FormData) {
  const { client, base, access } = await manager(formData);
  const key = String(formData.get("item"));
  const status = String(formData.get("status"));
  const waitingOn = String(formData.get("waiting_on"));
  if (!/^[a-z0-9_]{2,40}$/.test(key) || !ITEM_STATUSES.includes(status as never) || !WAITING_ON.includes(waitingOn as never)) {
    redirect(`${base}?e=save`);
  }
  const text = (name: string, max: number) => {
    const v = String(formData.get(name) ?? "").trim().slice(0, max);
    return v === "" ? null : v;
  };
  const { data: before } = await access.supabase.from("onboarding_items").select("status").eq("client_id", client).eq("item_key", key).maybeSingle();
  if (!before) redirect(`${base}?e=save`);
  const statusChanged = before.status !== status;
  const { error } = await access.supabase.from("onboarding_items").update({
    status, waiting_on: waitingOn, blocks_launch: formData.get("blocks_launch") === "on",
    reference: text("reference", 200), note: text("note", 1000),
    ...(statusChanged ? { status_source: "manual", evidence: null } : {}),
    updated_by: access.user.id, updated_at: new Date().toISOString(),
  }).eq("client_id", client).eq("item_key", key);
  if (error) redirect(`${base}?e=save`);
  if (statusChanged) {
    await access.supabase.from("audit_log").insert({
      workspace_id: access.client!.workspace_id, actor_kind: "user", actor_user_id: access.user.id, action: "onboarding.item_updated",
      entity_type: "client", entity_id: client, metadata: { item: key, from: before.status, to: status },
    });
  }
  redirect(`${base}?ok=saved#${key}`);
}

/** Run the automatic checks now: the store page scan and GLIO's own data. */
export async function runChecksAction(formData: FormData) {
  const { client, base } = await manager(formData);
  let target: string;
  try {
    const r = await runOnboardingChecks(serverDb(), client);
    target = `${base}?ok=checked&n=${r.changed}${r.scanError ? `&scan=${encodeURIComponent(r.scanError)}` : ""}`;
  } catch (err) {
    target = `${base}?e=checks&code=${encodeURIComponent(describeError(err).code)}`;
  }
  redirect(target);
}

/** Mark onboarding complete (or reopen it). */
export async function setOnboardingComplete(formData: FormData) {
  const { client, base, access } = await manager(formData);
  const done = formData.get("done") === "1";
  const { error } = await access.supabase.from("client_onboarding")
    .update({ completed_at: done ? new Date().toISOString() : null }).eq("client_id", client);
  if (error) redirect(`${base}?e=save`);
  await access.supabase.from("audit_log").insert({
    workspace_id: access.client!.workspace_id, actor_kind: "user", actor_user_id: access.user.id,
    action: done ? "onboarding.completed" : "onboarding.reopened", entity_type: "client", entity_id: client, metadata: {},
  });
  redirect(base);
}
