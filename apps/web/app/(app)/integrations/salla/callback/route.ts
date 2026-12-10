import { type NextRequest, NextResponse } from "next/server";
import { SallaConnector } from "@glio/connectors";
import { todayIn } from "@glio/core";
import { VaultSecretStore, connectStore, newSecretRef } from "@glio/sync";
import { clientAccess } from "@/lib/authz";
import { presetPeriod } from "@/lib/delta";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { SALLA_OAUTH_COOKIE, readPendingConnection } from "@/lib/oauth-state";
import { serverDb } from "@/lib/server-db";
import { syncClientStore } from "@/lib/store";

// The first sync of the last 30 days runs before the redirect (one request per store day).
export const maxDuration = 60;

/**
 * Salla returns the merchant here (the app's Callback URL in the Partners dashboard, Custom Mode:
 * https://www.glioagency.org/integrations/salla/callback) with ?code&scope&state (ADR-073).
 *
 * 1. The state must match the short-lived cookie set when "Connect Salla store" was pressed.
 * 2. The signed-in user must still be an owner/manager of that client (checked under RLS).
 * 3. The code (single use) is exchanged at once, server-side; the token set (access token 14 days,
 *    single-use refresh token 1 month) goes to Supabase Vault, the store is attached and audited.
 * 4. The last 30 complete days are synced right away. If that fails the store stays connected.
 * The code and tokens are never logged, stored in tables, or shown.
 */
export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  const params = request.nextUrl.searchParams;
  const pending = readPendingConnection(request.cookies.get(SALLA_OAUTH_COOKIE)?.value, params.get("state"));
  const go = (path: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
    res.cookies.set(SALLA_OAUTH_COOKIE, "", { path: "/integrations/salla", maxAge: 0 });
    return res;
  };
  if (!pending) {
    console.error(JSON.stringify({
      event: "salla_state_failed", has_cookie: Boolean(request.cookies.get(SALLA_OAUTH_COOKIE)?.value),
      has_state: Boolean(params.get("state")), has_code: Boolean(params.get("code")), host: request.nextUrl.host,
    }));
    // Arrived without pressing "Connect Salla store" in GLIO (e.g. straight from Salla): explain how to finish.
    return go("/integrations/salla/start");
  }

  const base = `/w/${pending.ws}/c/${pending.client}`;
  const code = params.get("code");
  if (!code) return go(`${base}?e=store&code=SALLA_CANCELLED#store`);

  const access = await clientAccess(pending.ws, pending.client);
  if (!access.canManage) return go(`${base}?e=forbidden#store`);
  if (!env.sallaConfigured()) return go(`${base}?e=store&code=SALLA_NOT_CONFIGURED#store`);

  let connected = false;
  // The scopes Salla granted (no secret): logged so a refused call can be read against them.
  let grantedScope: string | null = null;
  try {
    const connector = new SallaConnector();
    const tokens = await connector.exchangeCode({
      clientId: env.sallaClientId(), clientSecret: env.sallaClientSecret(), redirectUri: env.sallaRedirectUri(), code,
    });
    grantedScope = tokens.grantedScope ?? null;
    const store = await connector.getStore(tokens);
    const db = serverDb();
    await connectStore(
      { db, secrets: new VaultSecretStore(db) },
      { workspaceId: pending.ws, clientId: pending.client, userId: access.user.id, platform: "salla", store, tokens, secretRef: newSecretRef("salla") },
    );
    connected = true;
    console.info(JSON.stringify({ event: "salla_connected", client: pending.client, granted_scope: grantedScope }));
    const period = presetPeriod("30d", todayIn("Asia/Riyadh"));
    // Leave headroom under maxDuration (60 s) for the token exchange already done and the redirect.
    const r = await syncClientStore(db, pending.ws, pending.client, period.from, period.to, Math.max(5_000, 45_000 - (Date.now() - startedAt)));
    return go(`${base}?st=connected${r.complete ? "" : `&sd=${r.days}&sr=${r.remaining}`}#store`);
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: connected ? "salla_first_sync_failed" : "salla_connect_failed", client: pending.client, code: d.code, error: d.message, granted_scope: grantedScope }));
    return go(connected ? `${base}?st=connected&e=store&code=${encodeURIComponent(d.code)}#store`
      : `${base}?e=store&code=${encodeURIComponent(d.code)}#store`);
  }
}
