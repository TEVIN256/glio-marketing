import { type NextRequest, NextResponse } from "next/server";
import { MetaConnector } from "@glio/connectors";
import { VaultSecretStore, connectAdAccounts, createPendingConnection, newSecretRef } from "@glio/sync";
import { clientAccess } from "@/lib/authz";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { META_OAUTH_COOKIE, readPendingConnection } from "@/lib/oauth-state";
import { serverDb } from "@/lib/server-db";
import { finishAdConnection } from "@/lib/tiktok-connect";

// The first sync of the last 30 days runs before the redirect, so the client page opens with figures.
export const maxDuration = 60;

/**
 * Meta returns the user here (listed in the Meta app's Facebook Login for Business → Valid OAuth
 * Redirect URIs: https://www.glioagency.org/integrations/meta/callback) with ?code&state, or with
 * ?error=access_denied when the person cancels.
 *
 * 1. The state must match the short-lived cookie set when "Connect Meta" was pressed.
 * 2. The signed-in user must still be an owner/manager of that client (checked under RLS).
 * 3. The code is exchanged server-side. A system-user token (doesn't expire) is kept as is; a user
 *    token is swapped for a long-lived one. Meta's own expiry for it is saved (ADR-047). The token
 *    goes to Supabase Vault only.
 * 4. The ad accounts the business assigned to GLIO are listed. One: attached at once. Several: the
 *    owner chooses on /integrations/select/<id>.
 * 5. The last 30 complete days are synced right away.
 * The code and token are never logged, stored in tables, or shown.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const pending = readPendingConnection(request.cookies.get(META_OAUTH_COOKIE)?.value, params.get("state"));
  const go = (path: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
    res.cookies.set(META_OAUTH_COOKIE, "", { path: "/integrations/meta", maxAge: 0 });
    return res;
  };
  if (!pending) {
    console.error(JSON.stringify({
      event: "meta_state_failed", has_cookie: Boolean(request.cookies.get(META_OAUTH_COOKIE)?.value),
      has_state: Boolean(params.get("state")), has_code: Boolean(params.get("code")), host: request.nextUrl.host,
    }));
    return go("/app?e=tiktok_state");
  }

  const base = `/w/${pending.ws}/c/${pending.client}`;
  const code = params.get("code");
  if (!code) return go(`${base}?e=meta&code=META_CANCELLED`);

  const access = await clientAccess(pending.ws, pending.client);
  if (!access.canManage) return go(`${base}?e=forbidden`);
  if (!env.metaConfigured()) return go(`${base}?e=meta&code=META_NOT_CONFIGURED`);

  try {
    const connector = new MetaConnector({ appSecret: env.metaAppSecret() });
    const token = await connector.exchangeCode({
      appId: env.metaAppId(), appSecret: env.metaAppSecret(), redirectUri: env.metaRedirectUri(), code,
    });
    // A user token is swapped for a long-lived one; Meta then says when it stops working (ADR-047).
    const kept = await connector.keepableToken({ appId: env.metaAppId(), appSecret: env.metaAppSecret(), token: token.accessToken });
    const tokenExpiresAt = kept.expiresAt ? kept.expiresAt.toISOString() : null;
    const accounts = await connector.listAdAccounts(kept.accessToken);
    if (accounts.length === 0) return go(`${base}?e=meta&code=META_NO_ACCOUNTS`);

    const db = serverDb();
    const secrets = new VaultSecretStore(db);
    const authorised = accounts.map(({ status: _status, ...a }) => a);
    if (authorised.length > 1) {
      const id = await createPendingConnection(
        { db, secrets },
        { workspaceId: pending.ws, clientId: pending.client, userId: access.user.id, platform: "meta", accessToken: kept.accessToken, accounts: authorised, tokenExpiresAt },
      );
      return go(`/integrations/select/${id}`);
    }
    const result = await connectAdAccounts(
      { db, secrets },
      {
        workspaceId: pending.ws, clientId: pending.client, userId: access.user.id, platform: "meta",
        accessToken: kept.accessToken, secretRef: newSecretRef("meta"), accounts: authorised, scopes: ["ads_read"], tokenExpiresAt,
      },
    );
    return go(`${base}?${await finishAdConnection(db, pending.ws, pending.client, result, "meta")}`);
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "meta_connect_failed", client: pending.client, code: d.code, error: d.message }));
    return go(`${base}?e=meta&code=${encodeURIComponent(d.code)}`);
  }
}
