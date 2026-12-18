"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { todayIn } from "@glio/core";
import { VaultSecretStore, claimZidInstallForClient, claimZidInstallNewWorkspace, findPendingZidInstall } from "@glio/sync";
import { clientAccess } from "@/lib/authz";
import { presetPeriod } from "@/lib/delta";
import { describeError } from "@/lib/errors";
import { ZID_INSTALL_KEY_COOKIE } from "@/lib/oauth-state";
import { serverDb } from "@/lib/server-db";
import { syncClientStore } from "@/lib/store";
import { requireUser, supabaseAsUser } from "@/lib/supabase/server";

const SETUP = "/integrations/zid/setup";

async function openInstall(userId: string) {
  const key = (await cookies()).get(ZID_INSTALL_KEY_COOKIE)?.value ?? null;
  const pending = await findPendingZidInstall(serverDb(), { key, userId });
  if (!pending) redirect(`${SETUP}?e=ZID_INSTALL_GONE`);
  return pending;
}

/** The store's first 30 days, within the request's time; the daily job fills in the rest. */
async function finish(ws: string, client: string, startedAt: number): Promise<never> {
  (await cookies()).set(ZID_INSTALL_KEY_COOKIE, "", { path: "/", maxAge: 0 });
  let tail = "";
  try {
    const period = presetPeriod("30d", todayIn("Asia/Riyadh"));
    const r = await syncClientStore(serverDb(), ws, client, period.from, period.to, Math.max(5_000, 40_000 - (Date.now() - startedAt)));
    if (!r.complete) tail = `&sd=${r.days}&sr=${r.remaining}`;
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "zid_install_first_sync_failed", client, code: d.code, error: d.message }));
    tail = `&e=store&code=${encodeURIComponent(d.code)}`;
  }
  redirect(`/w/${ws}/c/${client}?st=connected${tail}#store`);
}

/** Finish the install with the merchant's own GLIO workspace (paid through Zid). */
export async function createWorkspaceFromZid() {
  const startedAt = Date.now();
  const { user } = await requireUser();
  const pending = await openInstall(user.id);
  let out: { workspaceId: string; clientId: string };
  try {
    const db = serverDb();
    out = await claimZidInstallNewWorkspace({ db, secrets: new VaultSecretStore(db) }, { installId: pending.id, userId: user.id });
    console.info(JSON.stringify({ event: "zid_install_workspace_created", workspace: out.workspaceId }));
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "zid_install_claim_failed", code: d.code, error: d.message }));
    redirect(`${SETUP}?e=${encodeURIComponent(d.code)}`);
  }
  return finish(out.workspaceId, out.clientId, startedAt);
}

/** Finish the install by connecting the store to a client the signed-in person manages (explicitly chosen). */
export async function connectZidInstallToClient(formData: FormData) {
  const startedAt = Date.now();
  const ws = String(formData.get("ws") ?? "");
  const client = String(formData.get("client") ?? "");
  const { user } = await requireUser();
  const pending = await openInstall(user.id);
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${SETUP}?e=FORBIDDEN`);
  try {
    const db = serverDb();
    await claimZidInstallForClient({ db, secrets: new VaultSecretStore(db) }, { installId: pending.id, userId: user.id, workspaceId: ws, clientId: client });
    console.info(JSON.stringify({ event: "zid_install_linked", client }));
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "zid_install_claim_failed", code: d.code, error: d.message }));
    redirect(`${SETUP}?e=${encodeURIComponent(d.code)}`);
  }
  return finish(ws, client, startedAt);
}

/**
 * "Not you?": sign out and come back to this page. The browser keeps the install's key cookie, so the
 * store is still there for the right person to create an account or sign in.
 */
export async function signOutToZidSetup() {
  await (await supabaseAsUser()).auth.signOut();
  redirect(SETUP);
}
