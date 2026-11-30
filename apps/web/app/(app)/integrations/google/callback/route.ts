import { type NextRequest, NextResponse } from "next/server";
import { GoogleAdsConnector } from "@glio/connectors";
import { VaultSecretStore, connectAdAccounts, createPendingConnection, newSecretRef } from "@glio/sync";
import { clientAccess } from "@/lib/authz";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { GOOGLE_OAUTH_COOKIE, readPendingConnection } from "@/lib/oauth-state";
import { serverDb } from "@/lib/server-db";
import { finishAdConnection } from "@/lib/tiktok-connect";

// The first sync of the last 30 days runs before the redirect, so the client page opens with figures.
export const maxDuration = 60;

/**
 * Google returns the user here (the OAuth client's Authorized redirect URI:
 * https://www.glioagency.org/integrations/google/callback) with ?code&state, or ?error=access_denied.
 *
 * 1. The state must match the short-lived cookie set when "Connect Google Ads" was pressed.
 * 2. The signed-in user must still be an owner/manager of that client (checked under RLS).
 * 3. The code is exchanged server-side. GLIO keeps Google's REFRESH token in Supabase Vault (access
 *    tokens last one hour and are minted per sync, ADR-048).
 * 4. The Google Ads accounts that login can report on are listed (directly, or under manager accounts).
 *    One: attached at once. Several: the owner chooses on /integrations/select/<id>.
 * 5. The last 30 complete days are synced right away.
 * The code and tokens are never logged, stored in tables, or shown.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const pending = readPendingConnection(request.cookies.get(GOOGLE_OAUTH_COOKIE)?.value, params.get("state"));
  const go = (path: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
    res.cookies.set(GOOGLE_OAUTH_COOKIE, "", { path: "/integrations/google", maxAge: 0 });
    return res;
  };
  if (!pending) {
    console.error(JSON.stringify({
      event: "google_ads_state_failed", has_cookie: Boolean(request.cookies.get(GOOGLE_OAUTH_COOKIE)?.value),
      has_state: Boolean(params.get("state")), has_code: Boolean(params.get("code")), host: request.nextUrl.host,
    }));
    return go("/app?e=tiktok_state");
  }

  const base = `/w/${pending.ws}/c/${pending.client}`;
  const code = params.get("code");
  if (!code) return go(`${base}?e=google&code=GOOGLE_ADS_CANCELLED`);
  // Google lists the scopes the person actually granted; without Google Ads nothing can be read.
  const granted = params.get("scope");
  if (granted && !granted.split(" ").includes("https://www.googleapis.com/auth/adwords")) {
    return go(`${base}?e=google&code=GOOGLE_ADS_SCOPE_MISSING`);
  }

  const access = await clientAccess(pending.ws, pending.client);
  if (!access.canManage) return go(`${base}?e=forbidden`);
  if (!env.googleAdsConfigured()) return go(`${base}?e=google&code=GOOGLE_ADS_NOT_CONFIGURED`);

  try {
    const connector = new GoogleAdsConnector();
    const tokens = await connector.exchangeCode({
      clientId: env.googleAdsClientId(), clientSecret: env.googleAdsClientSecret(), redirectUri: env.googleAdsRedirectUri(), code,
    });
    const accounts = await connector.listAdAccounts(tokens.accessToken);
    if (accounts.length === 0) return go(`${base}?e=google&code=GOOGLE_ADS_NO_ACCOUNTS`);

    const db = serverDb();
    const secrets = new VaultSecretStore(db);
    // The stored token is the REFRESH token (`accessToken` is the field name the shared flow uses).
    if (accounts.length > 1) {
      const id = await createPendingConnection(
        { db, secrets },
        { workspaceId: pending.ws, clientId: pending.client, userId: access.user.id, platform: "google_ads", accessToken: tokens.refreshToken, accounts },
      );
      return go(`/integrations/select/${id}`);
    }
    const result = await connectAdAccounts(
      { db, secrets },
      {
        workspaceId: pending.ws, clientId: pending.client, userId: access.user.id, platform: "google_ads",
        accessToken: tokens.refreshToken, secretRef: newSecretRef("google_ads"), accounts, scopes: ["adwords"],
      },
    );
    return go(`${base}?${await finishAdConnection(db, pending.ws, pending.client, result, "google_ads")}`);
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "google_ads_connect_failed", client: pending.client, code: d.code, error: d.message }));
    return go(`${base}?e=google&code=${encodeURIComponent(d.code)}`);
  }
}
