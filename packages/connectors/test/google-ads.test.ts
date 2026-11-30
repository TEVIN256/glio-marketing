import { describe, expect, it } from "vitest";
import { type FetchLike, GoogleAdsConnector, PlatformError, parseGoogleAdsExternalId } from "../src/index.ts";

/** SYNTHETIC Google Ads API (REST v26) responses, shaped after developers.google.com (rest/common/search, json-mappings, get-account-hierarchy). */
type Call = { url: string; method?: string; headers?: Record<string, string>; body?: string };
function fakeGoogle(route: (u: URL, body: Record<string, unknown> | null, headers: Record<string, string>) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
    const parsed = init?.body && init.headers?.["Content-Type"] === "application/json" ? JSON.parse(init.body) : null;
    const r = route(new URL(url), parsed, init?.headers ?? {});
    return { status: r.status ?? 200, json: async () => r.body };
  };
  return { fetch, calls };
}

describe("Google sign-in (OAuth web server flow, offline access)", () => {
  it("asks for the Google Ads scope with offline access and consent, and exchanges the code with a form body", async () => {
    const url = new URL(GoogleAdsConnector.authorizationUrl({ clientId: "cid", redirectUri: "https://app.example.test/integrations/google/callback", state: "s1" }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "cid", redirect_uri: "https://app.example.test/integrations/google/callback", response_type: "code",
      scope: "https://www.googleapis.com/auth/adwords", access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: "s1",
    });
    const { fetch, calls } = fakeGoogle(() => ({ body: { access_token: "test-access", refresh_token: "test-refresh", expires_in: 3599, token_type: "Bearer" } }));
    const t = await new GoogleAdsConnector({ fetch }).exchangeCode({ clientId: "cid", clientSecret: "sec", redirectUri: "https://x.example.test/cb", code: "c1" });
    expect(t).toEqual({ accessToken: "test-access", refreshToken: "test-refresh", expiresIn: 3599 });
    expect(calls[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[0]!.url).not.toContain("sec");
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({
      code: "c1", client_id: "cid", client_secret: "sec", redirect_uri: "https://x.example.test/cb", grant_type: "authorization_code",
    });
  });

  it("refresh keeps the stored refresh token; no refresh token on connect and a revoked one are clear errors", async () => {
    const ok = fakeGoogle(() => ({ body: { access_token: "a2", expires_in: 3599 } }));
    expect(await new GoogleAdsConnector({ fetch: ok.fetch }).refresh({ clientId: "c", clientSecret: "s", refreshToken: "r1" }))
      .toEqual({ accessToken: "a2", refreshToken: "r1", expiresIn: 3599 });
    const noRefresh = fakeGoogle(() => ({ body: { access_token: "a" } }));
    await expect(new GoogleAdsConnector({ fetch: noRefresh.fetch }).exchangeCode({ clientId: "c", clientSecret: "s", redirectUri: "u", code: "x" }))
      .rejects.toMatchObject({ code: "GOOGLE_ADS_NO_REFRESH_TOKEN" });
    const revoked = fakeGoogle(() => ({ status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } }));
    await expect(new GoogleAdsConnector({ fetch: revoked.fetch }).refresh({ clientId: "c", clientSecret: "s", refreshToken: "r1" }))
      .rejects.toMatchObject({ code: "GOOGLE_ADS_UNAUTHORIZED", retryable: false });
  });
});

describe("Google Ads accounts", () => {
  it("lists direct accounts and the client accounts under a manager (with the manager as login-customer-id); direct wins", async () => {
    const { fetch, calls } = fakeGoogle((u, _b, h) => {
      if (u.pathname.endsWith("customers:listAccessibleCustomers")) return { body: { resourceNames: ["customers/9990000001", "customers/1110000001"] } };
      if (u.pathname.includes("/customers/9990000001/")) {
        expect(h["login-customer-id"]).toBe("9990000001");
        return { body: { results: [
          { customerClient: { id: "1110000001", descriptiveName: "Test Client G1", currencyCode: "SAR", timeZone: "Asia/Riyadh", manager: false, status: "ENABLED" } },
          { customerClient: { id: "1110000002", descriptiveName: "Test Client G2", currencyCode: "SAR", timeZone: "Asia/Riyadh", manager: false, status: "ENABLED" } },
        ] } };
      }
      return { body: { results: [{ customerClient: { id: "1110000001", descriptiveName: "Test Client G1", currencyCode: "SAR", timeZone: "Asia/Riyadh" } }] } };
    });
    const accounts = await new GoogleAdsConnector({ fetch }).listAdAccounts("tok");
    expect(accounts).toEqual([
      { externalId: "1110000001", name: "Test Client G1", currency: "SAR", timezone: "Asia/Riyadh" },
      { externalId: "1110000002~9990000001", name: "Test Client G2", currency: "SAR", timezone: "Asia/Riyadh" },
    ]);
    expect(calls[0]!.url).toBe("https://googleads.googleapis.com/v26/customers:listAccessibleCustomers");
    expect(calls.every((c) => c.headers?.Authorization === "Bearer tok")).toBe(true);
    expect(JSON.parse(calls[1]!.body!).query).toContain("FROM customer_client WHERE customer_client.manager = FALSE");
  });

  it("Test-only access is reported as such (GLIO's Cloud project needs Explorer access)", async () => {
    const { fetch } = fakeGoogle((u) => u.pathname.endsWith("listAccessibleCustomers")
      ? { body: { resourceNames: ["customers/1"] } }
      : { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED", message: "The caller does not have permission",
        details: [{ "@type": "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
          errors: [{ errorCode: { authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" }, message: "x" }] }] } } });
    await expect(new GoogleAdsConnector({ fetch }).listAdAccounts("tok")).rejects.toMatchObject({ code: "GOOGLE_ADS_TEST_ACCESS_ONLY" });
  });

  it("external ids: direct, through a manager, and garbage refused", () => {
    expect(parseGoogleAdsExternalId("1234567890")).toEqual({ customerId: "1234567890", loginCustomerId: null });
    expect(parseGoogleAdsExternalId("1234567890~9876543210")).toEqual({ customerId: "1234567890", loginCustomerId: "9876543210" });
    expect(() => parseGoogleAdsExternalId("act_1/../x")).toThrow(PlatformError);
  });
});

describe("Google Ads report (daily per campaign)", () => {
  const page1 = {
    results: [
      { campaign: { resourceName: "customers/1110000002/campaigns/501", id: "501", name: "Test Search Campaign" }, segments: { date: "2026-11-01" },
        metrics: { costMicros: "120505000", impressions: "1000", clicks: "40", conversions: 2.5, conversionsValue: 450.125 } },
      { campaign: { id: "502", name: "Test PMax Campaign" }, segments: { date: "2026-11-01" }, metrics: { costMicros: "30000000", impressions: "500" } },
    ],
    nextPageToken: "test-page-2", fieldMask: "campaign.id,campaign.name,segments.date,metrics.costMicros", requestId: "req-1",
  };
  const page2 = { results: [{ campaign: { id: "501", name: "Test Search Campaign" }, segments: { date: "2026-11-02" },
    metrics: { costMicros: "99990000", impressions: "800", clicks: "20", conversions: 1, conversionsValue: 80 } }], requestId: "req-2" };

  it("queries campaign x date through the manager, follows pages, rounds micros to halalas and keeps fractional conversions", async () => {
    const { fetch, calls } = fakeGoogle((_u, b) => {
      if (String(b?.query).startsWith("SELECT customer.currency_code")) return { body: { results: [{ customer: { currencyCode: "SAR" } }] } };
      return { body: b?.pageToken === "test-page-2" ? page2 : page1 };
    });
    const g = new GoogleAdsConnector({ fetch });
    const req = { accessToken: "tok", externalAccountId: "1110000002~9990000001", dateFrom: "2026-11-01", dateTo: "2026-11-02" };
    const p1 = await g.fetchDailyReportPage({ ...req, page: 1 });
    expect(calls[0]!.url).toBe("https://googleads.googleapis.com/v26/customers/1110000002/googleAds:search");
    expect(calls[0]!.headers?.["login-customer-id"]).toBe("9990000001");
    expect(JSON.parse(calls[0]!.body!).query).toContain("WHERE segments.date BETWEEN '2026-11-01' AND '2026-11-02'");
    expect(p1.totalPages).toBe(2);
    expect(p1.rows).toEqual([
      { level: "campaign", entityId: "501", entityName: "Test Search Campaign", date: "2026-11-01", spend: "120.51", impressions: 1000, clicks: 40, conversions: "2.5", purchaseValue: "450.13" },
      { level: "campaign", entityId: "502", entityName: "Test PMax Campaign", date: "2026-11-01", spend: "30.00", impressions: 500, clicks: 0, conversions: "0", purchaseValue: "0" },
    ]);
    expect(JSON.stringify(p1.hashBasis)).not.toContain("req-1");
    const p2 = await g.fetchDailyReportPage({ ...req, page: 2 });
    expect(p2.rows[0]).toMatchObject({ date: "2026-11-02", spend: "99.99", conversions: "1", purchaseValue: "80.00" });
    expect(JSON.parse(calls.at(-1)!.body!).pageToken).toBe("test-page-2");
  });

  it("account totals come from FROM customer over the range; a direct account sends no login-customer-id", async () => {
    const { fetch, calls } = fakeGoogle((_u, b) => String(b?.query).startsWith("SELECT customer.currency_code")
      ? { body: { results: [{ customer: { currencyCode: "SAR" } }] } }
      : { body: { results: [{ metrics: { costMicros: "150505000", impressions: "1500", clicks: "40", conversions: 3.5, conversionsValue: 530.125 } }] } });
    const t = await new GoogleAdsConnector({ fetch }).fetchAccountTotals({ accessToken: "tok", externalAccountId: "1110000001", dateFrom: "2026-11-01", dateTo: "2026-11-02" });
    expect(t).toMatchObject({ empty: false, spend: "150.51", impressions: 1500, clicks: 40, conversions: "3.5", purchaseValue: "530.13" });
    expect(JSON.parse(calls[0]!.body!).query).toContain("FROM customer WHERE segments.date BETWEEN");
    expect(calls[0]!.headers?.["login-customer-id"]).toBeUndefined();
  });

  it("maps permission, quota, revoked-token and server errors", async () => {
    const fail = (status: number, errorCode: Record<string, string> | null, s = "") => new GoogleAdsConnector({
      fetch: fakeGoogle(() => ({ status, body: { error: { code: status, status: s, message: "m",
        details: errorCode ? [{ errors: [{ errorCode }] }] : [] } } })).fetch,
    }).fetchDailyReportPage({ accessToken: "t", externalAccountId: "1", dateFrom: "2026-11-01", dateTo: "2026-11-01", page: 1 }).catch((e) => e);
    expect(await fail(403, { authorizationError: "USER_PERMISSION_DENIED" }, "PERMISSION_DENIED")).toMatchObject({ code: "GOOGLE_ADS_FORBIDDEN", retryable: false });
    expect(await fail(429, { quotaError: "RESOURCE_EXHAUSTED" }, "RESOURCE_EXHAUSTED")).toMatchObject({ code: "GOOGLE_ADS_RATE_LIMITED", retryable: true });
    expect(await fail(401, { authenticationError: "OAUTH_TOKEN_REVOKED" }, "UNAUTHENTICATED")).toMatchObject({ code: "GOOGLE_ADS_UNAUTHORIZED" });
    expect(await fail(403, { authorizationError: "CUSTOMER_NOT_ENABLED" })).toMatchObject({ code: "GOOGLE_ADS_ACCOUNT_NOT_ENABLED" });
    expect(await fail(500, { internalError: "INTERNAL_ERROR" })).toMatchObject({ code: "GOOGLE_ADS_SERVER_ERROR", retryable: true });
  });
});
