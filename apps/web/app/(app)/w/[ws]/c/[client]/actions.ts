"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { DEMO_EXTERNAL_ID, GoogleAdsConnector, MetaConnector, SnapchatConnector, SallaConnector, TikTokConnector, ZidConnector, demoTikTokFetch } from "@glio/connectors";
import { addDays, todayIn } from "@glio/core";
import { ClaudeCommentaryModel, ResendMailer, createReportSnapshot, deliverReport, normalizeRecipients } from "@glio/reports";
import { InMemorySecretStore, VaultSecretStore, deleteClientData, disconnectAdAccount, disconnectStore, reconcile, runSync } from "@glio/sync";
import { clientAccess } from "@/lib/authz";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { GOOGLE_OAUTH_COOKIE, META_OAUTH_COOKIE, OAUTH_MAX_AGE_SECONDS, SALLA_OAUTH_COOKIE, SNAPCHAT_OAUTH_COOKIE, TIKTOK_OAUTH_COOKIE, ZID_OAUTH_COOKIE, newPendingConnection } from "@/lib/oauth-state";
import { syncClientStore, zidAppForNewConnections, zidKeys } from "@/lib/store";
import { checkManualReportLimit } from "@/lib/send-limits";
import { serverDb } from "@/lib/server-db";
import { loadToday } from "@/lib/today";
import { parseAlertSettingsForm } from "@/lib/alerts";
import { marginToBasisPoints } from "@/lib/break-even";
import { syncClientAds } from "@/lib/tiktok-sync";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Create a report snapshot. Allowed for owners, managers and analysts (checked under the user's RLS first). */
export async function generateReport(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const from = String(formData.get("from"));
  const to = String(formData.get("to"));
  const compare = formData.get("compare") === "hijri_year" ? "hijri_year" : "previous";
  const base = `/w/${ws}/c/${client}`;
  if (!ISO.test(from) || !ISO.test(to) || to < from) redirect(`${base}?e=period`);
  // Reports cover finished days only (Riyadh): no period ending today or later.
  if (to > addDays(todayIn("Asia/Riyadh"), -1)) redirect(`${base}?e=period_future&from=${from}&to=${to}`);

  const access = await clientAccess(ws, client);
  if (!access.canGenerate) redirect(`${base}?e=forbidden`);

  let snapshotId: string | null = null;
  let failure: string | null = null;
  try {
    const result = await createReportSnapshot(
      { db: serverDb(), model: env.anthropicConfigured() ? new ClaudeCommentaryModel() : null },
      { clientId: client, dateFrom: from, dateTo: to, createdBy: access.user.id, compare },
    );
    snapshotId = result.snapshotId;
  } catch (err) {
    const d = describeError(err);
    failure = d.code;
    console.error(JSON.stringify({ event: "report_failed", client, code: d.code, error: d.message }));
  }
  // redirect() must be called outside try/catch.
  redirect(snapshotId ? `${base}/r/${snapshotId}` : `${base}?e=report&code=${encodeURIComponent(failure ?? "UNKNOWN")}`);
}

/**
 * DEMO ONLY (GLIO_DEMO_MODE=1): attach a synthetic TikTok account to this
 * client and sync + reconcile the chosen period with fake numbers.
 * Owners and managers only.
 */
export async function loadDemoData(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const from = String(formData.get("from"));
  const to = String(formData.get("to"));
  const base = `/w/${ws}/c/${client}`;
  if (!env.demoMode()) redirect(base);
  if (!ISO.test(from) || !ISO.test(to) || to < from) redirect(`${base}?e=period`);
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);

  let failure: string | null = null;
  try {
    await syncDemo(ws, client, from, to);
  } catch (err) {
    const d = describeError(err);
    failure = d.code;
    console.error(JSON.stringify({ event: "demo_sync_failed", client, code: d.code, error: d.message }));
  }
  // redirect() must be called outside try/catch.
  redirect(failure ? `${base}?e=demo&code=${encodeURIComponent(failure)}` : `${base}?from=${from}&to=${to}`);
}

async function syncDemo(ws: string, client: string, from: string, to: string) {
  const db = serverDb();
  let [account] = await db.query(
    "select id from public.ad_accounts where client_id = $1 and platform = 'tiktok' and external_id = $2",
    [client, DEMO_EXTERNAL_ID],
  );
  if (!account) {
    [account] = await db.query(
      `insert into public.ad_accounts (workspace_id, client_id, platform, external_id, name, currency, timezone, status)
       values ($1, $2, 'tiktok', $3, 'Demo TikTok account (synthetic)', 'SAR', 'Asia/Riyadh', 'active') returning id`,
      [ws, client, DEMO_EXTERNAL_ID],
    );
    await db.query(
      "insert into public.ad_account_credentials (ad_account_id, workspace_id, secret_ref) values ($1, $2, 'demo://synthetic')",
      [account!.id, ws],
    );
  }
  const secrets = new InMemorySecretStore();
  await secrets.put("demo://synthetic", "demo-token-not-real");
  const deps = { db, connector: new TikTokConnector({ fetch: demoTikTokFetch }), secrets };
  const sync = await runSync(deps, { adAccountId: account!.id, kind: "manual", dateFrom: from, dateTo: to });
  if (sync.status !== "succeeded") {
    throw Object.assign(new Error(`Demo sync failed: ${sync.errorCode}`), { code: `SYNC_${sync.errorCode ?? "FAILED"}` });
  }
  await reconcile(deps, { syncRunId: sync.syncRunId });
}

/**
 * Start connecting TikTok for this client (owners and managers): remember the
 * request in a short-lived httpOnly cookie and send the user to TikTok's
 * authorization page. TikTok returns to /integrations/tiktok/callback.
 */
export async function connectTikTok(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);
  if (!env.tiktokConfigured()) redirect(`${base}?e=tiktok&code=TIKTOK_NOT_CONFIGURED`);

  const { state, cookie } = newPendingConnection(ws, client);
  const secure = ((await headers()).get("x-forwarded-proto") ?? "https") === "https";
  (await cookies()).set(TIKTOK_OAUTH_COOKIE, cookie, {
    httpOnly: true, secure, sameSite: "lax", path: "/integrations/tiktok", maxAge: OAUTH_MAX_AGE_SECONDS,
  });
  redirect(TikTokConnector.authorizationUrl({ appId: env.tiktokAppId(), redirectUri: env.tiktokRedirectUri(), state }));
}

/**
 * Sync the client's connected TikTok accounts (not the demo one) for the chosen
 * period, then reconcile each against TikTok's account totals. Owners and managers.
 */
export async function syncTikTok(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const from = String(formData.get("from"));
  const to = String(formData.get("to"));
  const base = `/w/${ws}/c/${client}`;
  if (!ISO.test(from) || !ISO.test(to) || to < from) redirect(`${base}?e=period`);
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);

  let failure: string | null = null;
  try {
    const synced = await syncClientAds(serverDb(), ws, client, from, to);
    if (synced === 0) throw Object.assign(new Error("No connected ad account"), { code: "TIKTOK_NO_ACCOUNTS" });
  } catch (err) {
    const d = describeError(err);
    failure = d.code;
    console.error(JSON.stringify({ event: "tiktok_sync_failed", client, code: d.code, error: d.message }));
  }
  // redirect() must be called outside try/catch.
  // Back to the view the sync was started from (e.g. syncing last year's Hijri dates for a comparison), same page only.
  const back = String(formData.get("back") ?? "");
  const view = back.startsWith(`${base}?`) && !/[\r\n#\\]/.test(back) ? back : `${base}?from=${from}&to=${to}`;
  redirect(failure ? `${base}?e=sync&code=${encodeURIComponent(failure)}` : `${view}&tt=synced`);
}

/** Save who receives this client's report and how often (owners/managers; enforced by RLS too). */
export async function saveReportSchedule(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);

  const { valid, invalid } = normalizeRecipients(String(formData.get("recipients") ?? ""));
  const frequency = ["off", "weekly", "monthly"].includes(String(formData.get("frequency"))) ? String(formData.get("frequency")) : "off";
  const weekday = Math.min(7, Math.max(1, Number(formData.get("weekday")) || 7));
  const language = formData.get("language") === "en" ? "en" : "ar";
  if (invalid.length > 0 || valid.length > 20) redirect(`${base}?e=recipients#email`);

  const { error } = await access.supabase.from("report_schedules").upsert(
    {
      client_id: client, workspace_id: ws, frequency, send_weekday: weekday, language, recipients: valid,
      updated_by: access.user.id, updated_at: new Date().toISOString(),
    },
    { onConflict: "client_id" },
  );
  if (error) {
    console.error(JSON.stringify({ event: "report_schedule_save_failed", client, code: error.code }));
    redirect(`${base}?e=email&code=${encodeURIComponent(error.code ?? "UNKNOWN")}#email`);
  }
  await access.supabase.from("audit_log").insert({
    workspace_id: ws, actor_kind: "user", actor_user_id: access.user.id, action: "report_schedule.updated",
    entity_type: "client", entity_id: client, metadata: { frequency, send_weekday: weekday, language, recipients: valid.length },
  });
  redirect(`${base}?mail=saved#email`);
}

/** Email the report for the chosen period to the saved recipients now (owners/managers). */
export async function sendReportNow(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const from = String(formData.get("from"));
  const to = String(formData.get("to"));
  const base = `/w/${ws}/c/${client}`;
  if (!ISO.test(from) || !ISO.test(to) || to < from) redirect(`${base}?e=period`);
  // Reports cover finished days only (Riyadh): no period ending today or later.
  if (to > addDays(todayIn("Asia/Riyadh"), -1)) redirect(`${base}?e=period_future&from=${from}&to=${to}`);
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);

  let outcome = "";
  try {
    if (!env.emailConfigured()) throw Object.assign(new Error("Email not configured"), { code: "RESEND_NOT_CONFIGURED" });
    const { data: schedule } = await access.supabase
      .from("report_schedules").select("recipients, language").eq("client_id", client).maybeSingle();
    const recipients = (schedule?.recipients as string[] | undefined) ?? [];
    if (recipients.length === 0) throw Object.assign(new Error("No recipients"), { code: "NO_RECIPIENTS" });
    await checkManualReportLimit(serverDb(), ws, client, recipients.length);
    const result = await deliverReport(
      {
        db: serverDb(), mailer: new ResendMailer(env.resendApiKey()),
        model: env.anthropicConfigured() ? new ClaudeCommentaryModel() : null,
        from: env.reportsFrom(), replyTo: env.reportsReplyTo(), appUrl: env.appUrl(),
      },
      { clientId: client, period: { from, to }, recipients, language: schedule?.language === "en" ? "en" : "ar", trigger: "manual", sentBy: access.user.id },
    );
    outcome = `mail=sent&n=${result.sent.length}&f=${result.failed.length}&u=${result.unsubscribed.length}`
      + (result.failed[0] ? `&code=${encodeURIComponent(result.failed[0].code)}` : "");
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "report_email_failed", client, code: d.code, error: d.message }));
    outcome = `e=email&code=${encodeURIComponent(d.code)}`;
  }
  // redirect() must be called outside try/catch.
  redirect(`${base}?from=${from}&to=${to}&${outcome}#email`);
}


/**
 * Delete the client and all its data (ADR-029). Owners only, checked under the
 * user's own permissions first, and the client's exact name must be typed.
 */
export async function deleteClient(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.client || access.role !== "owner") redirect(`${base}?e=forbidden#delete`);
  if (String(formData.get("confirm") ?? "").trim() !== access.client.name.trim()) redirect(`${base}?e=delete_confirm#delete`);

  let failure: string | null = null;
  try {
    const db = serverDb();
    const revoke = env.tiktokConfigured()
      ? async (accessToken: string) => { await new TikTokConnector().revokeToken({ appId: env.tiktokAppId(), appSecret: env.tiktokAppSecret(), accessToken }); }
      : undefined;
    const r = await deleteClientData({ db, secrets: new VaultSecretStore(db), revoke }, { workspaceId: ws, clientId: client, deletedBy: access.user.id });
    console.info(JSON.stringify({ event: "client_deleted", workspace: ws, deleted: r.deleted, secrets_deleted: r.secretsDeleted, secrets_failed: r.secretsFailed }));
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "client_delete_failed", client, code: d.code, error: d.message }));
    failure = d.code;
  }
  // redirect() must be called outside try/catch.
  if (failure) redirect(`${base}?e=delete&code=${encodeURIComponent(failure)}#delete`);
  redirect(`/w/${ws}?deleted=1`);
}

/** "Refresh" on the Today panel: fetch today's figures now (at most once a minute per account). */
export async function refreshToday(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const back = String(formData.get("back") ?? "");
  const access = await clientAccess(ws, client);
  if (!access.canView) redirect(`${base}?e=forbidden`);
  await loadToday(serverDb(), client, { refresh: true, force: true });
  redirect(`${back.startsWith(`${base}?`) || back === base ? back : base}#today`);
}

/**
 * Disconnect one TikTok ad account (owners/managers; ADR-034). Its history stays;
 * the token is revoked at TikTok unless another connected account shares it.
 */
export async function disconnectTikTokAccount(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const accountId = String(formData.get("account"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);

  let target = `${base}?e=tiktok&code=NOT_FOUND`;
  try {
    const db = serverDb();
    const connector = new TikTokConnector();
    const revoke = env.tiktokConfigured()
      ? async (accessToken: string) => { await connector.revokeToken({ appId: env.tiktokAppId(), appSecret: env.tiktokAppSecret(), accessToken }); }
      : undefined;
    const r = await disconnectAdAccount({ db, secrets: new VaultSecretStore(db), revoke }, { workspaceId: ws, clientId: client, adAccountId: accountId, userId: access.user.id });
    if (r.disconnected) {
      const how = r.revokedAtPlatform ? "revoked" : r.revokeError ? "failed" : "kept";
      console.info(JSON.stringify({ event: "tiktok_disconnected", client, token: how, revoke_error: r.revokeError }));
      target = `${base}?tt=disconnected&r=${how}&x=${r.expiredRequests}`;
    }
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "tiktok_disconnect_failed", client, code: d.code, error: d.message }));
    target = `${base}?e=tiktok&code=${encodeURIComponent(d.code)}`;
  }
  redirect(target);
}

/** Save the client's approximate gross margin (owners/managers; RLS enforces it too). Empty = remove. */
export async function saveMargin(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden#profit`);
  const bp = marginToBasisPoints(String(formData.get("margin") ?? ""));
  if (bp === null) redirect(`${base}?e=margin#profit`);
  const pct = (bp / 100).toFixed(2);
  const { error } = await access.supabase.from("client_economics").upsert(
    { client_id: client, workspace_id: ws, gross_margin_pct: pct, updated_by: access.user.id, updated_at: new Date().toISOString() },
    { onConflict: "client_id" },
  );
  if (error) redirect(`${base}?e=margin#profit`);
  await access.supabase.from("audit_log").insert({
    workspace_id: ws, actor_kind: "user", actor_user_id: access.user.id, action: "client.margin_updated",
    entity_type: "client", entity_id: client, metadata: { gross_margin_pct: pct },
  });
  redirect(`${base}?pm=saved#profit`);
}

/** Save the client's alert settings (ADR-067; owners/managers, RLS enforces it too). */
export async function saveAlertSettings(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden#alert-settings`);
  const row = parseAlertSettingsForm((name) => (formData.has(name) ? String(formData.get(name)) : null));
  if (!row) redirect(`${base}?e=alert_settings#alert-settings`);
  const { error } = await access.supabase.from("client_alert_settings").upsert(
    { client_id: client, workspace_id: ws, ...row, updated_by: access.user.id, updated_at: new Date().toISOString() },
    { onConflict: "client_id" },
  );
  if (error) redirect(`${base}?e=alert_settings#alert-settings`);
  await access.supabase.from("audit_log").insert({
    workspace_id: ws, actor_kind: "user", actor_user_id: access.user.id, action: "alert_settings.updated",
    entity_type: "client", entity_id: client, metadata: row,
  });
  redirect(`${base}?as=saved#alert-settings`);
}

/** Which sales count as this client's purchase value (website / in-app / TikTok Shop; owners/managers). */
export async function saveValueSources(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden#profit`);
  const chosen = ["website", "app", "shop"].filter((s) => formData.getAll("source").map(String).includes(s));
  if (chosen.length === 0) redirect(`${base}?e=sources#profit`);
  const { error } = await access.supabase.from("client_economics").upsert(
    { client_id: client, workspace_id: ws, value_sources: chosen, updated_by: access.user.id, updated_at: new Date().toISOString() },
    { onConflict: "client_id" },
  );
  if (error) redirect(`${base}?e=sources#profit`);
  await access.supabase.from("audit_log").insert({
    workspace_id: ws, actor_kind: "user", actor_user_id: access.user.id, action: "client.value_sources_updated",
    entity_type: "client", entity_id: client, metadata: { value_sources: chosen },
  });
  redirect(`${base}?pm=sources#profit`);
}

/** Start connecting the client's Zid store (read-only): state cookie, then Zid's authorize page. Owners/managers. */
export async function connectZid(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden#store`);
  // The App Market app once its keys are set (works for any store), else the private app (ADR-079).
  const app = zidAppForNewConnections();
  if (!app) redirect(`${base}?e=store&code=ZID_NOT_CONFIGURED#store`);
  const { state, cookie } = newPendingConnection(ws, client, Date.now(), app);
  const secure = ((await headers()).get("x-forwarded-proto") ?? "https") === "https";
  (await cookies()).set(ZID_OAUTH_COOKIE, cookie, {
    httpOnly: true, secure, sameSite: "lax", path: "/integrations/zid", maxAge: OAUTH_MAX_AGE_SECONDS,
  });
  redirect(ZidConnector.authorizationUrl({ clientId: zidKeys(app).clientId, redirectUri: env.zidRedirectUri(), state }));
}

/** Start connecting the client's Salla store (read-only, ADR-073): state cookie, then Salla's permission page. Owners/managers. */
export async function connectSalla(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden#store`);
  if (!env.sallaConfigured()) redirect(`${base}?e=store&code=SALLA_NOT_CONFIGURED#store`);
  const { state, cookie } = newPendingConnection(ws, client);
  const secure = ((await headers()).get("x-forwarded-proto") ?? "https") === "https";
  (await cookies()).set(SALLA_OAUTH_COOKIE, cookie, {
    httpOnly: true, secure, sameSite: "lax", path: "/integrations/salla", maxAge: OAUTH_MAX_AGE_SECONDS,
  });
  redirect(SallaConnector.authorizationUrl({ clientId: env.sallaClientId(), redirectUri: env.sallaRedirectUri(), state }));
}

/** Sync the client's store sales for the period on screen (at most the last 92 days of it). Owners/managers. */
export async function syncStore(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const from = String(formData.get("from"));
  const to = String(formData.get("to"));
  const base = `/w/${ws}/c/${client}`;
  if (!ISO.test(from) || !ISO.test(to) || to < from) redirect(`${base}?e=period`);
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden#store`);
  let failure: string | null = null;
  let partial = "";
  try {
    // The client page's maxDuration is 60 s: sync for up to 45 s, missing days first.
    const r = await syncClientStore(serverDb(), ws, client, from, to, 45_000);
    if (r.stores === 0) failure = "STORE_NOT_FOUND";
    else if (!r.complete) partial = `&sd=${r.days}&sr=${r.remaining}`;
  } catch (err) {
    const d = describeError(err);
    failure = d.code;
    console.error(JSON.stringify({ event: "store_sync_failed", client, code: d.code, error: d.message }));
  }
  redirect(failure ? `${base}?from=${from}&to=${to}&e=store&code=${encodeURIComponent(failure)}#store`
    : `${base}?from=${from}&to=${to}&st=synced${partial}#store`);
}

/** Disconnect the client's store: its sales are deleted and its tokens removed from Vault. Owners/managers. */
export async function disconnectStoreAction(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const connectionId = String(formData.get("connection"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden#store`);
  let target = `${base}?e=store&code=NOT_FOUND#store`;
  try {
    const db = serverDb();
    const ok = await disconnectStore({ db, secrets: new VaultSecretStore(db) }, { workspaceId: ws, clientId: client, connectionId, userId: access.user.id });
    if (ok) target = `${base}?st=disconnected#store`;
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "store_disconnect_failed", client, code: d.code, error: d.message }));
    target = `${base}?e=store&code=${encodeURIComponent(d.code)}#store`;
  }
  redirect(target);
}

/** Start connecting Snapchat ad accounts (reporting only): state cookie, then Snap's permission page. Owners/managers. */
export async function connectSnapchat(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);
  if (!env.snapchatConfigured()) redirect(`${base}?e=snapchat&code=SNAPCHAT_NOT_CONFIGURED`);
  const { state, cookie } = newPendingConnection(ws, client);
  const secure = ((await headers()).get("x-forwarded-proto") ?? "https") === "https";
  (await cookies()).set(SNAPCHAT_OAUTH_COOKIE, cookie, {
    httpOnly: true, secure, sameSite: "lax", path: "/integrations/snapchat", maxAge: OAUTH_MAX_AGE_SECONDS,
  });
  redirect(SnapchatConnector.authorizationUrl({ clientId: env.snapchatClientId(), redirectUri: env.snapchatRedirectUri(), state }));
}

/**
 * Start connecting Meta ad accounts (reporting only): state cookie, then Meta's Facebook Login for
 * Business dialog (the configuration fixes the system-user token and ads_read). Owners/managers.
 */
export async function connectMeta(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);
  if (!env.metaConfigured()) redirect(`${base}?e=meta&code=META_NOT_CONFIGURED`);
  const { state, cookie } = newPendingConnection(ws, client);
  const secure = ((await headers()).get("x-forwarded-proto") ?? "https") === "https";
  (await cookies()).set(META_OAUTH_COOKIE, cookie, {
    httpOnly: true, secure, sameSite: "lax", path: "/integrations/meta", maxAge: OAUTH_MAX_AGE_SECONDS,
  });
  redirect(MetaConnector.authorizationUrl({ appId: env.metaAppId(), configId: env.metaConfigId(), redirectUri: env.metaRedirectUri(), state }));
}

/** Start connecting Google Ads accounts (reporting only): state cookie, then Google's consent screen. Owners/managers. */
export async function connectGoogleAds(formData: FormData) {
  const ws = String(formData.get("ws"));
  const client = String(formData.get("client"));
  const base = `/w/${ws}/c/${client}`;
  const access = await clientAccess(ws, client);
  if (!access.canManage) redirect(`${base}?e=forbidden`);
  if (!env.googleAdsConfigured()) redirect(`${base}?e=google&code=GOOGLE_ADS_NOT_CONFIGURED`);
  const { state, cookie } = newPendingConnection(ws, client);
  const secure = ((await headers()).get("x-forwarded-proto") ?? "https") === "https";
  (await cookies()).set(GOOGLE_OAUTH_COOKIE, cookie, {
    httpOnly: true, secure, sameSite: "lax", path: "/integrations/google", maxAge: OAUTH_MAX_AGE_SECONDS,
  });
  redirect(GoogleAdsConnector.authorizationUrl({ clientId: env.googleAdsClientId(), redirectUri: env.googleAdsRedirectUri(), state }));
}
