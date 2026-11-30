import { describe, expect, it } from "vitest";
import { type FetchLike, MetaConnector, PlatformError, appSecretProof, purchaseOf } from "../src/index.ts";

/** SYNTHETIC Meta Graph API responses, shaped after developers.facebook.com (ad-account/insights, system-user/assigned_ad_accounts). */
const ACCOUNT = "100000000000001";
const row = (campaign: string, date: string, spend: string, extra: Record<string, unknown> = {}) => ({
  campaign_id: campaign, campaign_name: `Test Campaign ${campaign.slice(-1)}`, spend, impressions: "1000", clicks: "25",
  account_currency: "SAR", date_start: date, date_stop: date, ...extra,
});

function fakeMeta(routes: (u: URL) => { status?: number; body: unknown }) {
  const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init?.headers });
    const r = routes(new URL(url));
    return { status: r.status ?? 200, json: async () => r.body };
  };
  return { fetch, calls };
}

describe("Meta sign-in (Facebook Login for Business, system-user token)", () => {
  it("builds the dialog URL with the configuration and the code grant, and exchanges the code server-side", async () => {
    const url = new URL(MetaConnector.authorizationUrl({ appId: "app1", configId: "cfg1", redirectUri: "https://app.example.test/integrations/meta/callback", state: "s1" }));
    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v27.0/dialog/oauth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "app1", redirect_uri: "https://app.example.test/integrations/meta/callback", state: "s1", config_id: "cfg1",
      response_type: "code", override_default_response_type: "true",
    });
    expect(url.searchParams.has("scope")).toBe(false);

    const { fetch, calls } = fakeMeta(() => ({ body: { access_token: "test-bisu-token", token_type: "bearer" } }));
    const t = await new MetaConnector({ fetch }).exchangeCode({ appId: "app1", appSecret: "sec", redirectUri: "https://x.example.test/cb", code: "c1" });
    expect(t).toEqual({ accessToken: "test-bisu-token", expiresIn: null });
    const q = new URL(calls[0]!.url);
    expect(q.origin + q.pathname).toBe("https://graph.facebook.com/v27.0/oauth/access_token");
    expect(Object.fromEntries(q.searchParams)).toEqual({ client_id: "app1", redirect_uri: "https://x.example.test/cb", client_secret: "sec", code: "c1" });
  });

  it("a refused code is a token failure that names no secret", async () => {
    const { fetch } = fakeMeta(() => ({ status: 400, body: { error: { message: "Invalid verification code format.", type: "OAuthException", code: 100 } } }));
    const err = await new MetaConnector({ fetch }).exchangeCode({ appId: "a", appSecret: "top-secret", redirectUri: "u", code: "c" }).catch((e) => e);
    expect(err).toMatchObject({ code: "META_TOKEN_FAILED", retryable: false });
    expect(String(err.message)).not.toContain("top-secret");
  });

  it("lists the accounts assigned to the system user, de-duplicated, with currency and time zone", async () => {
    const { fetch, calls } = fakeMeta((u) => {
      if (u.pathname.endsWith("/me")) return { body: { id: "test-system-user-9" } };
      if (u.searchParams.get("after") === "c2") {
        return { body: { data: [{ id: `act_${ACCOUNT}`, account_id: ACCOUNT, name: "Test Meta Account", currency: "SAR", timezone_name: "Asia/Riyadh", account_status: 1 }] } };
      }
      return { body: {
        data: [
          { id: `act_${ACCOUNT}`, account_id: ACCOUNT, name: "Test Meta Account", currency: "SAR", timezone_name: "Asia/Riyadh", account_status: 1 },
          { id: "act_100000000000002", account_id: "100000000000002", name: "Test Meta Account 2", currency: "usd", timezone_name: "UTC", account_status: 2 },
        ],
        paging: { next: `https://graph.facebook.com/v27.0/test-system-user-9/assigned_ad_accounts?access_token=leaked&after=c2` },
      } };
    });
    const accounts = await new MetaConnector({ fetch, appSecret: "sec" }).listAdAccounts("tok");
    expect(accounts).toEqual([
      { externalId: ACCOUNT, name: "Test Meta Account", currency: "SAR", timezone: "Asia/Riyadh", status: 1 },
      { externalId: "100000000000002", name: "Test Meta Account 2", currency: null, timezone: "UTC", status: 2 },
    ]);
    expect(new URL(calls[1]!.url).pathname).toBe("/v27.0/test-system-user-9/assigned_ad_accounts");
    for (const c of calls) {
      const u = new URL(c.url);
      expect(u.searchParams.has("access_token")).toBe(false); // the token goes in the header only, never in a URL
      expect(c.headers?.Authorization).toBe("Bearer tok");
      expect(u.searchParams.get("appsecret_proof")).toBe(appSecretProof("tok", "sec"));
    }
  });

  it("falls back to the user's own ad accounts when the system-user path doesn't apply", async () => {
    const { fetch, calls } = fakeMeta((u) => {
      if (u.pathname.endsWith("/me")) return { body: { id: "test-user-1" } };
      if (u.pathname.endsWith("/assigned_ad_accounts")) return { status: 400, body: { error: { message: "Unsupported get request.", code: 100 } } };
      return { body: { data: [{ account_id: ACCOUNT, name: "Test Meta Account", currency: "SAR", timezone_name: "Asia/Riyadh", account_status: 1 }] } };
    });
    expect(await new MetaConnector({ fetch }).listAdAccounts("tok")).toHaveLength(1);
    expect(new URL(calls[2]!.url).pathname).toBe("/v27.0/me/adaccounts");

    // The same when Meta answers with a permission error, but an expired token is never papered over.
    const perm = fakeMeta((u) => u.pathname.endsWith("/me") ? { body: { id: "test-user-1" } }
      : u.pathname.endsWith("/assigned_ad_accounts") ? { status: 403, body: { error: { message: "Permissions error", code: 200 } } }
      : { body: { data: [{ account_id: ACCOUNT, currency: "SAR", timezone_name: "Asia/Riyadh", account_status: 1 }] } });
    expect(await new MetaConnector({ fetch: perm.fetch }).listAdAccounts("tok")).toHaveLength(1);
    const expired = fakeMeta((u) => u.pathname.endsWith("/me") ? { body: { id: "test-user-1" } } : { status: 400, body: { error: { code: 190 } } });
    await expect(new MetaConnector({ fetch: expired.fetch }).listAdAccounts("tok")).rejects.toMatchObject({ code: "META_UNAUTHORIZED" });
  });

  it("refuses a next-page link to another host", async () => {
    const { fetch } = fakeMeta((u) => u.pathname.endsWith("/me")
      ? { body: { id: "su" } }
      : { body: { data: [], paging: { next: "https://evil.example.test/steal" } } });
    await expect(new MetaConnector({ fetch }).listAdAccounts("tok")).rejects.toMatchObject({ code: "META_BAD_RESPONSE" });
  });
});

describe("Meta insights (daily per campaign)", () => {
  it("asks per campaign per day with Ads Manager's attribution, follows pages, and reads purchases", async () => {
    const page1 = {
      data: [
        row("test-camp-a", "2026-11-01", "120.50", {
          actions: [{ action_type: "link_click", value: "40" }, { action_type: "omni_purchase", value: "3" }, { action_type: "purchase", value: "3" }],
          action_values: [{ action_type: "omni_purchase", value: "450.125" }, { action_type: "purchase", value: "450.125" }],
        }),
        row("test-camp-b", "2026-11-01", "30"),
      ],
      paging: { cursors: { before: "b", after: "a1" }, next: `https://graph.facebook.com/v27.0/act_${ACCOUNT}/insights?access_token=x&after=a1` },
    };
    const page2 = { data: [row("test-camp-a", "2026-11-02", "99.99", { actions: [{ action_type: "purchase", value: "1" }], action_values: [{ action_type: "purchase", value: "80" }] })] };
    const { fetch, calls } = fakeMeta((u) => ({ body: u.searchParams.get("after") === "a1" ? page2 : page1 }));
    const meta = new MetaConnector({ fetch });
    const req = { accessToken: "tok", externalAccountId: ACCOUNT, dateFrom: "2026-11-01", dateTo: "2026-11-02" };
    const p1 = await meta.fetchDailyReportPage({ ...req, page: 1 });
    const q = Object.fromEntries(new URL(calls[0]!.url).searchParams);
    expect(new URL(calls[0]!.url).pathname).toBe(`/v27.0/act_${ACCOUNT}/insights`);
    expect(q).toMatchObject({ level: "campaign", time_increment: "1", use_unified_attribution_setting: "true" });
    expect(JSON.parse(q.time_range!)).toEqual({ since: "2026-11-01", until: "2026-11-02" });
    expect(p1.totalPages).toBe(2);
    expect(p1.endpoint).toBe("/act_{ad_account_id}/insights");
    expect(p1.rows).toEqual([
      { level: "campaign", entityId: "test-camp-a", entityName: "Test Campaign a", date: "2026-11-01", spend: "120.50", impressions: 1000, clicks: 25, conversions: "3", purchaseValue: "450.13" },
      { level: "campaign", entityId: "test-camp-b", entityName: "Test Campaign b", date: "2026-11-01", spend: "30.00", impressions: 1000, clicks: 25, conversions: "0", purchaseValue: "0" },
    ]);
    expect(JSON.stringify(p1.hashBasis)).not.toContain("paging");
    const p2 = await meta.fetchDailyReportPage({ ...req, page: 2 });
    expect(p2.rows[0]).toMatchObject({ date: "2026-11-02", conversions: "1", purchaseValue: "80.00" });
    expect(new URL(calls[1]!.url).searchParams.has("access_token")).toBe(false);
  });

  it("account totals come from level=account over the whole range", async () => {
    const { fetch, calls } = fakeMeta(() => ({ body: { data: [{
      spend: "150.50", impressions: "2000", clicks: "50", account_currency: "SAR",
      actions: [{ action_type: "omni_purchase", value: "3" }], action_values: [{ action_type: "omni_purchase", value: "450.12" }],
      date_start: "2026-11-01", date_stop: "2026-11-02",
    }] } }));
    const t = await new MetaConnector({ fetch }).fetchAccountTotals({ accessToken: "tok", externalAccountId: ACCOUNT, dateFrom: "2026-11-01", dateTo: "2026-11-02" });
    expect(t).toMatchObject({ empty: false, spend: "150.50", impressions: 2000, clicks: 50, conversions: "3", purchaseValue: "450.12" });
    const q = Object.fromEntries(new URL(calls[0]!.url).searchParams);
    expect(q.level).toBe("account");
    expect(q.time_increment).toBeUndefined();

    const empty = await new MetaConnector({ fetch: fakeMeta(() => ({ body: { data: [] } })).fetch })
      .fetchAccountTotals({ accessToken: "tok", externalAccountId: ACCOUNT, dateFrom: "2026-11-01", dateTo: "2026-11-02" });
    expect(empty).toMatchObject({ empty: true, spend: null, conversions: null });
  });

  it("purchases: omni_purchase first, then purchase, then the pixel purchase; none = 0", () => {
    expect(purchaseOf({ actions: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "2" }, { action_type: "purchase", value: "4" }] }))
      .toMatchObject({ type: "purchase", count: "4" });
    expect(purchaseOf({ actions: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "2" }] })).toMatchObject({ count: "2" });
    expect(purchaseOf({})).toEqual({ type: null, count: "0", value: null });
  });
});

describe("Meta errors say what to do", () => {
  const fail = (status: number, error: Record<string, unknown>) =>
    new MetaConnector({ fetch: fakeMeta(() => ({ status, body: { error } })).fetch })
      .fetchDailyReportPage({ accessToken: "tok", externalAccountId: ACCOUNT, dateFrom: "2026-11-01", dateTo: "2026-11-01", page: 1 }).catch((e) => e);

  it("maps token, permission, rate-limit and timeout errors", async () => {
    expect(await fail(400, { code: 190, message: "Error validating access token" })).toMatchObject({ code: "META_UNAUTHORIZED", retryable: false });
    expect(await fail(400, { code: 200, message: "Permissions error" })).toMatchObject({ code: "META_FORBIDDEN", retryable: false });
    expect(await fail(400, { code: 100, error_subcode: 3191001 })).toMatchObject({ code: "META_FORBIDDEN" });
    expect(await fail(400, { code: 80000, message: "There have been too many calls from this ad-account." })).toMatchObject({ code: "META_RATE_LIMITED", retryable: true });
    expect(await fail(400, { code: 17 })).toMatchObject({ code: "META_RATE_LIMITED", retryable: true });
    expect(await fail(400, { code: 100, error_subcode: 1504018 })).toMatchObject({ code: "META_TIMEOUT", retryable: true });
    expect(await fail(500, { code: 2, is_transient: true })).toMatchObject({ code: "META_SERVER_ERROR", retryable: true });
    const e = await fail(400, { code: 190 });
    expect(e).toBeInstanceOf(PlatformError);
    expect(e.platform).toBe("meta");
  });
});

describe("Meta token lifetime (ADR-047)", () => {
  it("a user token is swapped for a long-lived one, then Meta's own expiry is read", async () => {
    const exp = Math.floor(Date.parse("2027-01-29T08:00:00Z") / 1000);
    const { fetch, calls } = fakeMeta((u) => {
      if (u.pathname.endsWith("/debug_token")) {
        const long = u.searchParams.get("input_token") === "test-long-user-token";
        return { body: { data: { type: "USER", is_valid: true, expires_at: long ? exp : Math.floor(Date.now() / 1000) + 3600 } } };
      }
      return { body: { access_token: "test-long-user-token", token_type: "bearer", expires_in: 5183944 } };
    });
    const kept = await new MetaConnector({ fetch }).keepableToken({ appId: "app1", appSecret: "sec", token: "test-short-user-token" });
    expect(kept).toEqual({ accessToken: "test-long-user-token", type: "USER", expiresAt: new Date(exp * 1000) });
    const swap = new URL(calls[1]!.url);
    expect(swap.pathname).toBe("/v27.0/oauth/access_token");
    expect(Object.fromEntries(swap.searchParams)).toEqual({
      grant_type: "fb_exchange_token", client_id: "app1", client_secret: "sec", fb_exchange_token: "test-short-user-token",
    });
    const debug = new URL(calls[0]!.url);
    expect(debug.pathname).toBe("/v27.0/debug_token");
    expect(debug.searchParams.get("access_token")).toBe("app1|sec"); // the app token Meta documents for debug_token (server-side only)
  });

  it("a system-user token is kept as is; expires_at 0 means no time-based expiry; an invalid token is refused", async () => {
    const sys = fakeMeta(() => ({ body: { data: { type: "SYSTEM_USER", is_valid: true, expires_at: 0 } } }));
    expect(await new MetaConnector({ fetch: sys.fetch }).keepableToken({ appId: "a", appSecret: "s", token: "test-bisu" }))
      .toEqual({ accessToken: "test-bisu", type: "SYSTEM_USER", expiresAt: null });
    expect(sys.calls).toHaveLength(1);
    const bad = fakeMeta(() => ({ body: { data: { type: "SYSTEM_USER", is_valid: false, expires_at: 0 } } }));
    await expect(new MetaConnector({ fetch: bad.fetch }).keepableToken({ appId: "a", appSecret: "s", token: "t" })).rejects.toMatchObject({ code: "META_TOKEN_FAILED" });
  });
});
