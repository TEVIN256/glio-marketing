import { describe, expect, it } from "vitest";
import { type FetchLike, PlatformError, SallaConnector, redactSallaOrder, storeDayOf } from "../src/index.ts";
import { sallaOrder, sallaPage } from "./fixtures/salla-orders.ts";

const tokens = { accessToken: "test-access-token", refreshToken: "test-refresh-token", expiresIn: null };
const ok = (body: unknown) => ({ status: 200, json: async () => body });

describe("Salla OAuth (Custom Mode)", () => {
  it("builds the authorize URL with offline_access and state, and exchanges the code with a form body", async () => {
    const url = new URL(SallaConnector.authorizationUrl({ clientId: "123", redirectUri: "https://app.example.test/integrations/salla/callback", state: "s1" }));
    expect(url.origin + url.pathname).toBe("https://accounts.salla.sa/oauth2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "123", response_type: "code", redirect_uri: "https://app.example.test/integrations/salla/callback", scope: "offline_access", state: "s1",
    });

    let seen: { url: string; body?: string; headers?: Record<string, string> } | null = null;
    const fetch: FetchLike = async (u, init) => {
      seen = { url: u, body: init?.body, headers: init?.headers };
      return ok({ access_token: "at", expires: 1209599, refresh_token: "rt", scope: "orders.read offline_access", token_type: "bearer" });
    };
    const t = await new SallaConnector({ fetch }).exchangeCode({ clientId: "123", clientSecret: "sec", redirectUri: "https://x.example.test/cb", code: "c1" });
    expect(t).toEqual({ accessToken: "at", refreshToken: "rt", expiresIn: 1209599, grantedScope: "orders.read offline_access" });
    expect(seen!.url).toBe("https://accounts.salla.sa/oauth2/token");
    expect(seen!.url).not.toContain("sec");
    expect(seen!.headers).toMatchObject({ "Content-Type": "application/x-www-form-urlencoded" });
    expect(Object.fromEntries(new URLSearchParams(seen!.body))).toEqual({
      grant_type: "authorization_code", client_id: "123", client_secret: "sec", redirect_uri: "https://x.example.test/cb", scope: "offline_access", code: "c1",
    });
  });

  it("refreshes with the refresh token, reading expires_in", async () => {
    let body = "";
    const fetch: FetchLike = async (_u, init) => {
      body = init?.body ?? "";
      return ok({ access_token: "at2", expires_in: 1209599, refresh_token: "rt2", token_type: "bearer" });
    };
    expect(await new SallaConnector({ fetch }).refresh({ clientId: "1", clientSecret: "s", refreshToken: "rt1" }))
      .toEqual({ accessToken: "at2", refreshToken: "rt2", expiresIn: 1209599, grantedScope: null });
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({ grant_type: "refresh_token", refresh_token: "rt1", client_id: "1", client_secret: "s" });
  });

  it("refuses a missing token, a reused refresh token (invalid_grant), and never retries the token endpoint", async () => {
    const noRefresh: FetchLike = async () => ok({ access_token: "at", expires: 1209599 });
    await expect(new SallaConnector({ fetch: noRefresh }).exchangeCode({ clientId: "1", clientSecret: "s", redirectUri: "u", code: "c" }))
      .rejects.toMatchObject({ code: "SALLA_TOKEN_FAILED", retryable: false });
    const reused: FetchLike = async () => ({ status: 401, json: async () => ({ error: "invalid_grant", error_description: "The provided authorization grant … is invalid" }) });
    await expect(new SallaConnector({ fetch: reused }).refresh({ clientId: "1", clientSecret: "s", refreshToken: "used" }))
      .rejects.toMatchObject({ code: "SALLA_TOKEN_FAILED", retryable: false });
    // Salla busy or down is not a refused token (the store isn't marked for reconnecting), and is never retried at once.
    const down: FetchLike = async () => ({ status: 503, json: async () => ({}) });
    await expect(new SallaConnector({ fetch: down }).refresh({ clientId: "1", clientSecret: "s", refreshToken: "r" }))
      .rejects.toMatchObject({ code: "SALLA_TOKEN_UNAVAILABLE", retryable: false });
    const busy: FetchLike = async () => ({ status: 429, json: async () => ({}) });
    await expect(new SallaConnector({ fetch: busy }).refresh({ clientId: "1", clientSecret: "s", refreshToken: "r" }))
      .rejects.toMatchObject({ code: "SALLA_TOKEN_UNAVAILABLE", retryable: false });
    const unreachable: FetchLike = async () => { throw new Error("timeout"); };
    await expect(new SallaConnector({ fetch: unreachable }).refresh({ clientId: "1", clientSecret: "s", refreshToken: "r" }))
      .rejects.toMatchObject({ code: "SALLA_NETWORK", retryable: false });
  });

  it("gives every call a time limit", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const fetch: FetchLike = async (url, init) => {
      signals.push(init?.signal);
      return url.includes("/oauth2/") ? ok({ access_token: "at", expires: 1, refresh_token: "rt" }) : ok({ status: 200, success: true, data: { id: 1 } });
    };
    const c = new SallaConnector({ fetch });
    await c.refresh({ clientId: "1", clientSecret: "s", refreshToken: "r" });
    await c.getStore(tokens);
    expect(signals).toHaveLength(2);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
  });
});

describe("Salla store and errors", () => {
  it("sends the bearer token; reads id, name and currency (no time zone in Salla's store details)", async () => {
    const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, headers: init?.headers });
      return ok({ status: 200, success: true, data: { id: 1601633483, name: "Test Store", currency: "SAR", email: "merchant@example.test", mobile: "+966500000000" } });
    };
    expect(await new SallaConnector({ fetch }).getStore(tokens)).toEqual({ externalId: "1601633483", name: "Test Store", timezone: null, currency: "SAR" });
    expect(calls[0]!.url).toBe("https://api.salla.dev/admin/v2/store/info");
    expect(calls[0]!.headers).toMatchObject({ Authorization: "Bearer test-access-token" });
  });

  it("maps Salla's documented errors", async () => {
    const answer = (status: number, body: unknown): FetchLike => async () => ({ status, json: async () => body });
    const scope = answer(401, { status: 401, success: false, error: { code: "Unauthorized", message: "The access token should have access to one of those scopes: orders.read" } });
    const e = await new SallaConnector({ fetch: scope }).ordersForDay(tokens, "2026-01-01", "Asia/Riyadh").catch((x) => x);
    expect(e).toMatchObject({ code: "SALLA_SCOPE_MISSING", retryable: false });
    expect(e.message).toContain("orders.read");
    const invalid = answer(401, { status: 401, success: false, error: { code: "Unauthorized", message: "The access token is invalid" } });
    await expect(new SallaConnector({ fetch: invalid }).getStore(tokens)).rejects.toMatchObject({ code: "SALLA_UNAUTHORIZED", retryable: false });
    // Salla's own error (no token in it) is kept in the message for the log line.
    await expect(new SallaConnector({ fetch: invalid }).getStore(tokens)).rejects.toThrow(/\/store\/info; salla: .*The access token is invalid/);
    await expect(new SallaConnector({ fetch: invalid }).getStore(tokens)).rejects.not.toThrow(new RegExp(tokens.accessToken));
    const busy = await new SallaConnector({ fetch: answer(429, { status: 429, success: false, error: { code: "too_many_requests" } }) }).getStore(tokens).catch((x) => x);
    expect(busy).toBeInstanceOf(PlatformError);
    expect(busy).toMatchObject({ code: "SALLA_RATE_LIMITED", retryable: true });
    await expect(new SallaConnector({ fetch: answer(200, { status: 200, success: false }) }).getStore(tokens)).rejects.toMatchObject({ code: "SALLA_BAD_RESPONSE" });
    await expect(new SallaConnector({ fetch: answer(200, { status: 200, success: true, data: {} }) }).getStore(tokens)).rejects.toMatchObject({ code: "SALLA_NO_STORE" });
  });
});

describe("Salla orders", () => {
  it("asks for the day before to the day after, reads pages in order, de-duplicates, keeps only the day's orders, and drops personal data", async () => {
    const urls: string[] = [];
    const page1 = Array.from({ length: 30 }, (_, i) => sallaOrder(i + 1));
    const page2 = [
      sallaOrder(30), // again: the list shifted between pages
      sallaOrder(31),
      sallaOrder(32, { date: { date: "2026-01-02 00:30:00.000000", timezone: "Asia/Riyadh" } }), // the next store day
      sallaOrder(33, { date: { date: "2025-12-31 21:30:00.000000", timezone: "UTC" } }), // 00:30 on Jan 1 in Riyadh: this day
    ];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      const page = new URL(url).searchParams.get("page");
      return ok(page === "1" ? sallaPage(page1, 1, 2, 34) : sallaPage(page2, 2, 2, 34));
    };
    const day = await new SallaConnector({ fetch }).ordersForDay(tokens, "2026-01-01", "Asia/Riyadh");
    expect(Object.fromEntries(new URL(urls[0]!).searchParams)).toEqual({ from_date: "2025-12-31", to_date: "2026-01-02", per_page: "30", page: "1" });
    expect(new URL(urls[0]!).pathname).toBe("/admin/v2/orders");
    expect(urls).toHaveLength(2);
    expect(day.orders.map((o) => o.id)).toEqual([...Array.from({ length: 31 }, (_, i) => String(i + 1)), "33"]);
    expect(day.outsideDay).toBe(1);
    expect(day.totalReported).toBe(34);
    const text = JSON.stringify(day);
    for (const personal of ["Test Customer", "customer@example.test", "500000000", "Test City", "Test Product", "TESTTXN0001", "example.test/account"]) {
      expect(text).not.toContain(personal);
    }
    expect(day.orders[0]).toEqual({
      id: "1", reference_id: "900001", date: "2026-01-01 10:00:00.000000", timezone: "Asia/Riyadh", status: "in_progress",
      total: "100", currency: "SAR", exchange_base_currency: "SAR", exchange_currency: "SAR", exchange_rate: "1.00000000",
      refund_amount: "0", refund_currency: "SAR", pending_refund_amount: null, source: "store",
    });
  });

  it("refuses a list without pagination rather than guessing how many pages there are", async () => {
    const fetch: FetchLike = async () => ok({ status: 200, success: true, data: [sallaOrder(1)] });
    await expect(new SallaConnector({ fetch }).ordersForDay(tokens, "2026-01-01", "Asia/Riyadh")).rejects.toMatchObject({ code: "SALLA_BAD_RESPONSE" });
  });

  it("refuses an order without a readable date or time zone", async () => {
    const fetch: FetchLike = async () => ok(sallaPage([sallaOrder(1, { date: { date: "2026-01-01 10:00:00.000000" } })], 1, 1, 1));
    await expect(new SallaConnector({ fetch }).ordersForDay(tokens, "2026-01-01", "Asia/Riyadh")).rejects.toMatchObject({ code: "SALLA_BAD_DATE" });
    expect(() => storeDayOf({ id: "1", date: "2026-01-01 10:00:00", timezone: "Not/AZone" }, "Asia/Riyadh")).toThrow(/unreadable date/);
    expect(storeDayOf({ id: "1", date: "2026-07-01 22:30:00.000000", timezone: "Europe/London" }, "Asia/Riyadh")).toBe("2026-07-02"); // BST +1 → Riyadh +3
  });

  it("refuses an order without an id rather than merging it with others", () => {
    expect(() => redactSallaOrder({ ...sallaOrder(1), id: undefined })).toThrow(PlatformError);
    expect(() => redactSallaOrder({ ...sallaOrder(1), id: " " })).toThrow(/without an id/);
    expect(redactSallaOrder({ ...sallaOrder(1), id: "abc" }).id).toBe("abc");
  });

  it("redacts a string total and refund amounts as written", () => {
    const r = redactSallaOrder(sallaOrder(5, {
      total: { amount: "250.50", currency: "sar" }, status: { slug: "restoring" },
      payment_actions: { refund_action: { refund_amount: { amount: 40.5, currency: "SAR" }, pending_refund_amount: 10 } },
    }));
    expect(r).toMatchObject({ total: "250.50", currency: "SAR", status: "restoring", refund_amount: "40.5", pending_refund_amount: "10" });
  });
});
