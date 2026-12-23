import { type NextRequest, NextResponse } from "next/server";
import { ZidConnector } from "@glio/connectors";
import { todayIn } from "@glio/core";
import { VaultSecretStore, connectStore, createPendingZidInstall, newSecretRef, reconnectZidStore } from "@glio/sync";
import { clientAccess } from "@/lib/authz";
import { presetPeriod } from "@/lib/delta";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import {
  ZID_INSTALL_COOKIE, ZID_INSTALL_KEY_COOKIE, ZID_INSTALL_KEY_MAX_AGE_SECONDS, ZID_OAUTH_COOKIE, readPendingConnection, readZidInstallState,
} from "@/lib/oauth-state";
import { serverDb } from "@/lib/server-db";
import { resubscribeZidStore, syncClientStore, zidKeys } from "@/lib/store";

// The first sync of the last 30 days runs before the redirect (one request per store day).
export const maxDuration = 60;

/**
 * Zid returns the merchant here (the Callback URL of both Zid apps:
 * https://www.glioagency.org/integrations/zid/callback) with ?code&state.
 *
 * Two journeys, told apart by which short-lived cookie matches the returned state:
 *
 *  A. "Connect Zid store" pressed in GLIO (ADR-039): the signed-in user must still be an
 *     owner/manager of that client; the store is attached to it and the last 30 days synced.
 *  B. Activate pressed in the Zid App Market (ADR-079, /integrations/zid/install): nobody need be
 *     signed in. The code is exchanged here, at once (Zid's rule). A store GLIO already knows gets its
 *     new tokens (reinstall, new permissions); a new store becomes a pending install and the merchant
 *     continues on /integrations/zid/setup (create a GLIO account or sign in).
 *
 * The code and tokens are never logged, stored in tables, or shown. A denial on Zid's page never
 * reaches this route (Zid returns the merchant to their dashboard).
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  if (readZidInstallState(request.cookies.get(ZID_INSTALL_COOKIE)?.value, state)) return install(request, params.get("code"));
  return connect(request, Date.now());
}

async function install(request: NextRequest, code: string | null) {
  const go = (path: string, key?: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
    res.cookies.set(ZID_INSTALL_COOKIE, "", { path: "/integrations/zid", maxAge: 0 });
    if (key) {
      res.cookies.set(ZID_INSTALL_KEY_COOKIE, key, {
        httpOnly: true, secure: request.nextUrl.protocol === "https:", sameSite: "lax", path: "/", maxAge: ZID_INSTALL_KEY_MAX_AGE_SECONDS,
      });
    }
    return res;
  };
  if (!code) return go("/integrations/zid/setup?e=ZID_CANCELLED");
  if (!env.zidMarketConfigured()) return go("/integrations/zid/setup?e=ZID_NOT_CONFIGURED");
  try {
    const connector = new ZidConnector();
    const tokens = await connector.exchangeCode({ ...zidKeys("market"), redirectUri: env.zidRedirectUri(), code });
    const store = await connector.getStore(tokens);
    const db = serverDb();
    const deps = { db, secrets: new VaultSecretStore(db) };
    const reconnected = await reconnectZidStore(deps, { store, tokens });
    console.info(JSON.stringify({ event: "zid_app_authorized", store: store.externalId, reconnected }));
    if (reconnected > 0) {
      await resubscribeZidStore(db, store.externalId); // Zid deleted the order-event webhooks on uninstall (ADR-081)
      return go("/integrations/zid/setup?st=reconnected");
    }
    const { key } = await createPendingZidInstall(deps, { store, tokens });
    return go("/integrations/zid/setup", key);
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "zid_app_install_failed", code: d.code, error: d.message }));
    return go(`/integrations/zid/setup?e=${encodeURIComponent(d.code)}`);
  }
}

async function connect(request: NextRequest, startedAt: number) {
  const params = request.nextUrl.searchParams;
  const pending = readPendingConnection(request.cookies.get(ZID_OAUTH_COOKIE)?.value, params.get("state"));
  const go = (path: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
    res.cookies.set(ZID_OAUTH_COOKIE, "", { path: "/integrations/zid", maxAge: 0 });
    return res;
  };
  if (!pending) {
    console.error(JSON.stringify({
      event: "zid_state_failed", has_cookie: Boolean(request.cookies.get(ZID_OAUTH_COOKIE)?.value),
      has_state: Boolean(params.get("state")), has_code: Boolean(params.get("code")), host: request.nextUrl.host,
    }));
    // Arrived without pressing "Connect Zid store" in GLIO (e.g. straight from Zid): explain how to finish.
    return go("/integrations/zid/start");
  }

  const base = `/w/${pending.ws}/c/${pending.client}`;
  const code = params.get("code");
  if (!code) return go(`${base}?e=store&code=ZID_CANCELLED#store`);

  const access = await clientAccess(pending.ws, pending.client);
  if (!access.canManage) return go(`${base}?e=forbidden#store`);
  const app = pending.app ?? "private";
  if (app === "market" ? !env.zidMarketConfigured() : !env.zidConfigured()) return go(`${base}?e=store&code=ZID_NOT_CONFIGURED#store`);

  let connected = false;
  try {
    const connector = new ZidConnector();
    const tokens = await connector.exchangeCode({ ...zidKeys(app), redirectUri: env.zidRedirectUri(), code });
    const store = await connector.getStore(tokens);
    const db = serverDb();
    await connectStore(
      { db, secrets: new VaultSecretStore(db) },
      { workspaceId: pending.ws, clientId: pending.client, userId: access.user.id, platform: "zid", zidApp: app, store, tokens, secretRef: newSecretRef("zid") },
    );
    connected = true;
    console.info(JSON.stringify({ event: "zid_connected", client: pending.client, app }));
    const period = presetPeriod("30d", todayIn("Asia/Riyadh"));
    // Leave headroom under maxDuration (60 s) for the token exchange already done and the redirect.
    const r = await syncClientStore(db, pending.ws, pending.client, period.from, period.to, Math.max(5_000, 45_000 - (Date.now() - startedAt)));
    return go(`${base}?st=connected${r.complete ? "" : `&sd=${r.days}&sr=${r.remaining}`}#store`);
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: connected ? "zid_first_sync_failed" : "zid_connect_failed", client: pending.client, code: d.code, error: d.message }));
    return go(connected ? `${base}?st=connected&e=store&code=${encodeURIComponent(d.code)}#store`
      : `${base}?e=store&code=${encodeURIComponent(d.code)}#store`);
  }
}
