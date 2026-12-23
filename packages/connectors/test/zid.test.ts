import { describe, expect, it } from "vitest";
import { type FetchLike, PlatformError, ZidConnector, redactOrder, utcOffsetFor } from "../src/index.ts";
import { zidOrder } from "./fixtures/zid-orders.ts";

const tokens = { authorization: "test-authorization-jwt", managerToken: "test-manager-token", refreshToken: "test-refresh", expiresIn: null };

describe("Zid OAuth", () => {
  it("builds the authorize URL with state and exchanges the code with a form body", async () => {
    const url = new URL(ZidConnector.authorizationUrl({ clientId: "123", redirectUri: "https://app.example.test/integrations/zid/callback", state: "s1" }));
    expect(url.origin + url.pathname).toBe("https://oauth.zid.sa/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "123", redirect_uri: "https://app.example.test/integrations/zid/callback", response_type: "code", state: "s1",
    });

    let seen: { url: string; body?: string; headers?: Record<string, string> } | null = null;
    const fetch: FetchLike = async (u, init) => {
      seen = { url: u, body: init?.body, headers: init?.headers };
      return { status: 200, json: async () => ({ token_type: "Bearer", expires_in: 94608000, authorization: "a", access_token: "m", refresh_token: "r" }) };
    };
    const t = await new ZidConnector({ fetch }).exchangeCode({ clientId: "123", clientSecret: "sec", redirectUri: "https://x.example.test/cb", code: "c1" });
    expect(t).toEqual({ authorization: "a", managerToken: "m", refreshToken: "r", expiresIn: 94608000 });
    expect(seen!.url).toBe("https://oauth.zid.sa/oauth/token");
    expect(seen!.url).not.toContain("sec"); // secret in the body, never the URL
    expect(Object.fromEntries(new URLSearchParams(seen!.body))).toEqual({
      grant_type: "authorization_code", client_id: "123", client_secret: "sec", redirect_uri: "https://x.example.test/cb", code: "c1",
    });
  });

  it("refuses a token response that lacks a token, and maps 401 to a reconnect error", async () => {
    const missing: FetchLike = async () => ({ status: 200, json: async () => ({ authorization: "a", access_token: "m" }) });
    await expect(new ZidConnector({ fetch: missing }).refresh({ clientId: "1", clientSecret: "s", redirectUri: "u", refreshToken: "r" }))
      .rejects.toMatchObject({ code: "ZID_TOKEN_FAILED" });
    const denied: FetchLike = async () => ({ status: 401, json: async () => ({}) });
    await expect(new ZidConnector({ fetch: denied }).getStore(tokens)).rejects.toMatchObject({ code: "ZID_UNAUTHORIZED", retryable: false });
    const busy: FetchLike = async () => ({ status: 429, json: async () => ({}) });
    const err = await new ZidConnector({ fetch: busy }).getStore(tokens).catch((e) => e);
    expect(err).toBeInstanceOf(PlatformError);
    expect(err.retryable).toBe(true);
  });
});

describe("Zid store and orders", () => {
  it("sends both tokens and English on every call; reads store id, name, time zone and currency", async () => {
    const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, headers: init?.headers });
      if (url.endsWith("/localization")) return { status: 200, json: async () => ({ localization: { currency: { code: "SAR" } } }) };
      return { status: 200, json: async () => ({ store: { id: 42, title: "Test Store", timezone: "Asia/Riyadh", email: "store@example.test" } }) };
    };
    expect(await new ZidConnector({ fetch }).getStore(tokens)).toEqual({ externalId: "42", name: "Test Store", timezone: "Asia/Riyadh", currency: "SAR" });
    expect(calls[0]!.url).toBe("https://api.zid.sa/v1/managers/account/store");
    expect(calls[0]!.headers).toMatchObject({
      Authorization: "Bearer test-authorization-jwt", "X-Manager-Token": "test-manager-token", "Accept-Language": "en",
    });
  });

  it("asks for one store day with an explicit offset, follows pages, de-duplicates, and drops personal data", async () => {
    const urls: string[] = [];
    const page1 = Array.from({ length: 100 }, (_, i) => zidOrder(i + 1));
    const page2 = [zidOrder(100), zidOrder(101)]; // 100 again: the list shifted between pages
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      const page = new URL(url).searchParams.get("page");
      return { status: 200, json: async () => ({ status: "object", orders: page === "1" ? page1 : page2, total_order_count: 102 }) };
    };
    const day = await new ZidConnector({ fetch }).ordersForDay(tokens, "2026-01-01", "+0300");
    const q = Object.fromEntries(new URL(urls[0]!).searchParams);
    expect(q).toEqual({
      payload_type: "simple", per_page: "100", date_attribute: "created_at",
      date_from: "2026-01-01T00:00:00.000+0300", date_to: "2026-01-01T23:59:59.999+0300", page: "1",
    });
    expect(urls).toHaveLength(2);
    expect(day.orders).toHaveLength(101);
    const text = JSON.stringify(day);
    for (const personal of ["Test Customer", "customer@example.test", "966500000000", "Test Street", "Test City"]) expect(text).not.toContain(personal);
    expect(day.orders[0]).toEqual({
      id: "1", created_at: "2026-01-01 10:00:00", status: "new", payment_status: "paid", order_total: "100.00", order_total_string: "100.00 SAR", transaction_amount: null, transaction_amount_string: null, currency_code: "SAR", source: "Store",
    });
  });

  it("redacts numeric totals and status codes as text, and computes UTC offsets", () => {
    expect(redactOrder(zidOrder(7, { order_total: 55.5, order_status: { name: "x", code: 3 } }))).toMatchObject({ order_total: "55.5", status: "3" });
    expect(utcOffsetFor("Asia/Riyadh", "2026-06-01")).toBe("+0300");
    expect(utcOffsetFor("UTC", "2026-06-01")).toBe("+0000");
  });

  it("refuses an order without an id rather than merging it with others", () => {
    expect(() => redactOrder({ ...zidOrder(1), id: undefined })).toThrow(PlatformError);
    expect(() => redactOrder({ ...zidOrder(1), id: "" })).toThrow(/without an id/);
    expect(redactOrder({ ...zidOrder(1), id: 12 }).id).toBe("12");
  });

  it("gives every call a time limit; a call that times out is a retryable network error", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const fetch: FetchLike = async (url, init) => {
      signals.push(init?.signal);
      return url.includes("/oauth/") ? { status: 200, json: async () => ({ authorization: "a", access_token: "m", refresh_token: "r" }) }
        : { status: 200, json: async () => ({ store: { id: 1 } }) };
    };
    const c = new ZidConnector({ fetch });
    await c.refresh({ clientId: "1", clientSecret: "s", redirectUri: "u", refreshToken: "r" });
    await c.getStore(tokens); // store + localization
    expect(signals).toHaveLength(3);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
    const stuck: FetchLike = async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };
    await expect(new ZidConnector({ fetch: stuck }).ordersForDay(tokens, "2026-01-01", "+0300")).rejects.toMatchObject({ code: "ZID_NETWORK", retryable: true });
  });
});

describe("Zid error codes say what to fix", () => {
  it("a refused token request is about the app keys, a scope 401 is about permissions", async () => {
    const tokenRefused: FetchLike = async () => ({ status: 401, json: async () => ({ error: "invalid_client", message: "Client authentication failed" }) });
    await expect(new ZidConnector({ fetch: tokenRefused }).exchangeCode({ clientId: "1", clientSecret: "s", redirectUri: "u", code: "c" }))
      .rejects.toMatchObject({ code: "ZID_TOKEN_FAILED" });
    const scope401: FetchLike = async () => ({ status: 401, json: async () => ({ status: "error", message: { description: "The token is missing the required scope" } }) });
    await expect(new ZidConnector({ fetch: scope401 }).getStore({ authorization: "a", managerToken: "m", refreshToken: "r", expiresIn: null }))
      .rejects.toMatchObject({ code: "ZID_SCOPE_MISSING" });
    const plain401: FetchLike = async () => ({ status: 401, json: async () => ({}) });
    const e = await new ZidConnector({ fetch: plain401 }).getStore({ authorization: "a", managerToken: "m", refreshToken: "r", expiresIn: null }).catch((x) => x);
    expect(e).toMatchObject({ code: "ZID_UNAUTHORIZED" });
    expect(e.message).toContain("/managers/account/store");
  });
});


describe("Zid store webhooks (ADR-081)", () => {
  it("subscribes with a POST to /managers/webhooks: both tokens, JSON body with the credentials; maps refusals", async () => {
    const seen: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string }> = [];
    const fetch: FetchLike = async (url, init) => {
      seen.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
      return { status: 200, json: async () => ({ status: "object", data: { id: "w1", event: "order.create" } }) };
    };
    await new ZidConnector({ fetch }).createWebhook(tokens, {
      event: "order.create", targetUrl: "https://www.example.test/api/zid/orders?store=42", originalId: "glio-orders", username: "glio", password: "p".repeat(64),
    });
    expect(seen[0]!.url).toBe("https://api.zid.sa/v1/managers/webhooks");
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.headers).toMatchObject({ Authorization: "Bearer test-authorization-jwt", "X-Manager-Token": "test-manager-token", "Content-Type": "application/json" });
    expect(JSON.parse(seen[0]!.body!)).toEqual({
      event: "order.create", target_url: "https://www.example.test/api/zid/orders?store=42", original_id: "glio-orders", username: "glio", password: "p".repeat(64),
    });
    const noScope: FetchLike = async () => ({ status: 401, json: async () => ({ message: { description: "missing scope third_webhook_write" } }) });
    await expect(new ZidConnector({ fetch: noScope }).createWebhook(tokens, { event: "order.create", targetUrl: "u", originalId: "o", username: "u", password: "p" }))
      .rejects.toMatchObject({ code: "ZID_SCOPE_MISSING" });
    const invalid: FetchLike = async () => ({ status: 422, json: async () => ({}) });
    await expect(new ZidConnector({ fetch: invalid }).createWebhook(tokens, { event: "order.create", targetUrl: "u", originalId: "o", username: "u", password: "p" }))
      .rejects.toMatchObject({ code: "ZID_HTTP_ERROR" });
  });
});
