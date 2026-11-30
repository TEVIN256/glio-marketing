import { minorUnitDigits } from "@glio/core";
import { microToDecimal } from "../snapchat/connector.ts";
import {
  type AccountTotals, type AccountTotalsRequest, type DailyMetricRow, type DailyReportRequest, type FetchLike,
  PlatformError, type ReportingConnector, type ReportPage,
} from "../types.ts";

/**
 * Google Ads API (REST), READ-ONLY reporting (GLIO never changes Google Ads).
 *
 * Verified against developers.google.com (read 2026-11-30, pages updated 2026-11-13/19):
 *  - api-policy/access-levels, get-started/dev-token: developer tokens were sunset on 2026-09-09; access is
 *    per Google Cloud project (Test → Explorer: automated, up to 2,880 operations/day on production
 *    accounts → Basic → Standard). A developer-token header is optional and ignored.
 *  - identity/protocols/oauth2/web-server: authorize at https://accounts.google.com/o/oauth2/v2/auth
 *    (client_id, redirect_uri, response_type=code, scope, access_type=offline for a refresh token,
 *    prompt=consent, state); exchange at POST https://oauth2.googleapis.com/token (form: code, client_id,
 *    client_secret, redirect_uri, grant_type=authorization_code); refresh with grant_type=refresh_token.
 *    Access tokens last one hour (concepts/call-structure). Scope: https://www.googleapis.com/auth/adwords
 *    (rest/auth) - the only Google Ads scope; GLIO only reads.
 *  - rest/auth: Authorization: Bearer; `login-customer-id` (no hyphens) when acting on a client
 *    account through a manager account; not needed for an account the user can access directly.
 *  - account-management/listing-accounts: GET /v26/customers:listAccessibleCustomers → resourceNames
 *    ["customers/<id>"], only accounts where the user was added directly (often a manager).
 *    account-management/get-account-hierarchy: `customer_client` from an account returns it and all
 *    transitive descendants (descriptive_name, currency_code, time_zone, manager, status).
 *  - rest/common/search: POST /v26/customers/<id>/googleAds:search {query, pageToken}; pages of up to
 *    10,000 rows; nextPageToken absent on the last page (reporting/paging). rest/design/json-mappings:
 *    results use lowerCamelCase (metrics.costMicros, metrics.conversionsValue, segments.date).
 *  - common-errors / best-practices/error-types: AuthenticationError.OAUTH_TOKEN_REVOKED/INVALID,
 *    AuthorizationError.USER_PERMISSION_DENIED / CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION (Test access),
 *    CUSTOMER_NOT_ENABLED, RESOURCE_EXHAUSTED (quota; wait), INTERNAL_ERROR / DEADLINE_EXCEEDED (retry).
 *
 * Purchases: metrics.conversions and metrics.conversions_value are the account's primary conversions
 * (what Google Ads shows as "Conversions" / "Conv. value"); conversions can be fractional.
 *
 * External ids: "<customer id>" for an account the user reaches directly, "<customer id>~<manager id>"
 * for one reached through a manager (Google's own composite-id convention); the manager id is sent as
 * login-customer-id.
 */

export const GOOGLE_ADS_API_VERSION = "v26";
export const GOOGLE_ADS_API_BASE = `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}`;
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
export const GOOGLE_ADS_MAX_DAYS = 31;
const MAX_ACCESSIBLE = 50;
const MAX_PAGES = 50;

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number | null;
}

export interface GoogleAdsAccount {
  /** "<customer id>" or "<customer id>~<manager id>" (see above). */
  externalId: string;
  name: string | null;
  currency: string | null;
  timezone: string | null;
}

export interface GoogleAdsConnectorOptions {
  fetch?: FetchLike;
  apiBase?: string;
}

type Json = Record<string, unknown>;

/** "123~456" → customer 123 through manager 456; "123" → direct. Ids are digits only. */
export function parseGoogleAdsExternalId(externalId: string): { customerId: string; loginCustomerId: string | null } {
  const m = /^(\d{1,20})(?:~(\d{1,20}))?$/.exec(externalId.trim());
  if (!m) throw new PlatformError(`Not a Google Ads account id: ${externalId.slice(0, 40)}`, "google_ads", "GOOGLE_ADS_BAD_ACCOUNT_ID", false);
  return { customerId: m[1]!, loginCustomerId: m[2] && m[2] !== m[1] ? m[2] : null };
}

export class GoogleAdsConnector implements ReportingConnector {
  readonly platform = "google_ads" as const;
  readonly maxDaysPerRequest = GOOGLE_ADS_MAX_DAYS;
  private readonly fetchImpl: FetchLike;
  private readonly apiBase: string;
  private readonly pageTokens = new Map<string, string>();
  private readonly currencies = new Map<string, string | null>();

  constructor(opts: GoogleAdsConnectorOptions = {}) {
    this.fetchImpl = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.apiBase = opts.apiBase ?? GOOGLE_ADS_API_BASE;
  }

  /** Offline access (a refresh token) and the consent screen every time, so a reconnect always yields a refresh token. */
  static authorizationUrl(args: { clientId: string; redirectUri: string; state: string }): string {
    const q = new URLSearchParams({
      client_id: args.clientId, redirect_uri: args.redirectUri, response_type: "code", scope: GOOGLE_ADS_SCOPE,
      access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: args.state,
    });
    return `${GOOGLE_AUTH_URL}?${q.toString()}`;
  }

  exchangeCode(args: { clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<GoogleTokens> {
    return this.token({
      code: args.code, client_id: args.clientId, client_secret: args.clientSecret, redirect_uri: args.redirectUri, grant_type: "authorization_code",
    });
  }

  /** A fresh one-hour access token from the stored refresh token (Google keeps the same refresh token). */
  refresh(args: { clientId: string; clientSecret: string; refreshToken: string }): Promise<GoogleTokens> {
    return this.token({
      client_id: args.clientId, client_secret: args.clientSecret, refresh_token: args.refreshToken, grant_type: "refresh_token",
    }, args.refreshToken);
  }

  private async token(form: Record<string, string>, refreshTokenFallback?: string): Promise<GoogleTokens> {
    let res;
    try {
      res = await this.fetchImpl(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(form).toString(),
      });
    } catch {
      throw new PlatformError("Could not reach Google's sign-in service", "google_ads", "GOOGLE_ADS_NETWORK", true);
    }
    const body = (await res.json().catch(() => null)) as Json | null;
    if (res.status !== 200 || !body) {
      if (res.status >= 500 || res.status === 429) throw new PlatformError(`Google sign-in error ${res.status}`, "google_ads", "GOOGLE_ADS_SERVER_ERROR", true);
      // invalid_grant: the refresh token was revoked or expired - the person must connect again.
      if (body?.error === "invalid_grant" && refreshTokenFallback) {
        throw new PlatformError("Google refused the stored sign-in (reconnect needed)", "google_ads", "GOOGLE_ADS_UNAUTHORIZED", false);
      }
      throw new PlatformError(`Google refused the token request (HTTP ${res.status})`, "google_ads", "GOOGLE_ADS_TOKEN_FAILED", false);
    }
    const accessToken = str(body.access_token);
    const refreshToken = str(body.refresh_token) ?? refreshTokenFallback ?? null;
    if (!accessToken) throw new PlatformError("Google's token response is missing the access token", "google_ads", "GOOGLE_ADS_TOKEN_FAILED", false);
    if (!refreshToken) throw new PlatformError("Google didn't grant offline access (no refresh token)", "google_ads", "GOOGLE_ADS_NO_REFRESH_TOKEN", false);
    const expiresIn = Number(body.expires_in);
    return { accessToken, refreshToken, expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : null };
  }

  /**
   * The non-manager, enabled accounts the signed-in person can report on: those accessible directly,
   * and those under any manager account they can access. An account reachable directly is listed
   * without a manager. A manager that can't be read (e.g. not enabled) is skipped, not fatal.
   */
  async listAdAccounts(accessToken: string): Promise<GoogleAdsAccount[]> {
    const accessible = await this.call(accessToken, "GET", `${this.apiBase}/customers:listAccessibleCustomers`, null, null);
    const ids = arr(accessible.resourceNames).map((r) => /^customers\/(\d+)$/.exec(String(r))?.[1]).filter((x): x is string => Boolean(x)).slice(0, MAX_ACCESSIBLE);
    const out = new Map<string, GoogleAdsAccount>();
    let lastError: unknown = null;
    for (const root of ids) {
      let rows: Json[];
      try {
        rows = await this.searchAll(accessToken, root, root,
          "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.manager = FALSE AND customer_client.status = 'ENABLED'");
      } catch (err) {
        if (err instanceof PlatformError && (err.code === "GOOGLE_ADS_UNAUTHORIZED" || err.code === "GOOGLE_ADS_TEST_ACCESS_ONLY")) throw err;
        lastError = err;
        continue;
      }
      for (const r of rows) {
        const c = (r.customerClient ?? {}) as Json;
        const id = str(c.id);
        if (!id || !/^\d+$/.test(id)) continue;
        const direct = id === root;
        if (out.has(id) && !direct) continue; // keep the direct route when there is one
        const currency = str(c.currencyCode);
        out.set(id, {
          externalId: direct ? id : `${id}~${root}`, name: str(c.descriptiveName),
          currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null, timezone: str(c.timeZone),
        });
      }
    }
    if (out.size === 0 && lastError) throw lastError;
    return [...out.values()];
  }

  async fetchDailyReportPage(req: DailyReportRequest): Promise<ReportPage> {
    const { customerId, loginCustomerId } = parseGoogleAdsExternalId(req.externalAccountId);
    assertDay(req.dateFrom);
    assertDay(req.dateTo);
    const query = "SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, "
      + "metrics.conversions, metrics.conversions_value FROM campaign "
      + `WHERE segments.date BETWEEN '${req.dateFrom}' AND '${req.dateTo}'`;
    const key = `${req.externalAccountId}|${req.dateFrom}|${req.dateTo}`;
    const pageToken = req.page === 1 ? null : this.pageTokens.get(`${key}|${req.page}`) ?? null;
    if (req.page > 1 && !pageToken) throw new Error(`No next page ${req.page} for this Google Ads report`);
    const body = await this.call(req.accessToken, "POST", `${this.apiBase}/customers/${customerId}/googleAds:search`,
      { query, ...(pageToken ? { pageToken } : {}) }, loginCustomerId);
    const currency = await this.currency(req.accessToken, customerId, loginCustomerId);
    const rows: DailyMetricRow[] = [];
    for (const r of arr(body.results) as Json[]) {
      const campaign = (r.campaign ?? {}) as Json;
      const metrics = (r.metrics ?? {}) as Json;
      const date = str((r.segments as Json | undefined)?.date);
      const id = str(campaign.id);
      if (!id || !date || date < req.dateFrom || date > req.dateTo) continue;
      rows.push({
        level: "campaign", entityId: id, entityName: str(campaign.name), date,
        spend: microToDecimal(int64(metrics.costMicros) ?? "0", currency),
        impressions: intOf(metrics.impressions),
        clicks: intOf(metrics.clicks),
        conversions: conversions(metrics.conversions),
        purchaseValue: valueOf(metrics.conversionsValue, currency),
      });
    }
    const next = str(body.nextPageToken);
    if (next) this.pageTokens.set(`${key}|${req.page + 1}`, next);
    return {
      endpoint: "/customers/{customer_id}/googleAds:search",
      requestParams: { query, login_customer: Boolean(loginCustomerId), page: req.page },
      payload: body,
      hashBasis: withoutVolatile(body),
      page: req.page,
      totalPages: next ? req.page + 1 : req.page,
      rows,
    };
  }

  /** Google's own totals for the account over the range (FROM customer, no date segment selected). */
  async fetchAccountTotals(req: AccountTotalsRequest): Promise<AccountTotals> {
    const { customerId, loginCustomerId } = parseGoogleAdsExternalId(req.externalAccountId);
    assertDay(req.dateFrom);
    assertDay(req.dateTo);
    const query = "SELECT metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value "
      + `FROM customer WHERE segments.date BETWEEN '${req.dateFrom}' AND '${req.dateTo}'`;
    const body = await this.call(req.accessToken, "POST", `${this.apiBase}/customers/${customerId}/googleAds:search`, { query }, loginCustomerId);
    const currency = await this.currency(req.accessToken, customerId, loginCustomerId);
    const row = (arr(body.results)[0] as Json | undefined) ?? null;
    const m = (row?.metrics ?? {}) as Json;
    return {
      endpoint: "/customers/{customer_id}/googleAds:search",
      requestParams: { query, login_customer: Boolean(loginCustomerId) },
      payload: body, hashBasis: withoutVolatile(body),
      empty: !row,
      spend: row ? microToDecimal(int64(m.costMicros) ?? "0", currency) : null,
      impressions: row ? intOf(m.impressions) : null,
      clicks: row ? intOf(m.clicks) : null,
      conversions: row ? conversions(m.conversions) : null,
      purchaseValue: row ? valueOf(m.conversionsValue, currency) : null,
    };
  }

  private async currency(accessToken: string, customerId: string, loginCustomerId: string | null): Promise<string | null> {
    if (this.currencies.has(customerId)) return this.currencies.get(customerId)!;
    const body = await this.call(accessToken, "POST", `${this.apiBase}/customers/${customerId}/googleAds:search`,
      { query: "SELECT customer.currency_code FROM customer" }, loginCustomerId);
    const c = str(((arr(body.results)[0] as Json | undefined)?.customer as Json | undefined)?.currencyCode);
    const out = c && /^[A-Z]{3}$/.test(c) ? c : null;
    this.currencies.set(customerId, out);
    return out;
  }

  private async searchAll(accessToken: string, customerId: string, loginCustomerId: string | null, query: string): Promise<Json[]> {
    const out: Json[] = [];
    let pageToken: string | null = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const body: Json = await this.call(accessToken, "POST", `${this.apiBase}/customers/${customerId}/googleAds:search`,
        { query, ...(pageToken ? { pageToken } : {}) }, loginCustomerId);
      out.push(...(arr(body.results) as Json[]));
      pageToken = str(body.nextPageToken);
      if (!pageToken) break;
    }
    return out;
  }

  private async call(accessToken: string, method: "GET" | "POST", url: string, body: Json | null, loginCustomerId: string | null): Promise<Json> {
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    if (loginCustomerId) headers["login-customer-id"] = loginCustomerId;
    let res;
    try {
      res = await this.fetchImpl(url, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch {
      throw new PlatformError("Could not reach Google Ads", "google_ads", "GOOGLE_ADS_NETWORK", true);
    }
    const json = (await res.json().catch(() => null)) as Json | null;
    if (res.status !== 200 || !json || json.error) throw googleAdsError(res.status, json);
    return json;
  }
}

/** The first Google Ads error code in a failure (e.g. "USER_PERMISSION_DENIED"), if any. */
function failureCode(body: Json | null): string | null {
  const details = arr((body?.error as Json | undefined)?.details) as Json[];
  for (const d of details) {
    for (const e of arr(d.errors) as Json[]) {
      const code = e.errorCode as Json | undefined;
      const v = code ? Object.values(code)[0] : undefined;
      if (typeof v === "string") return v;
    }
  }
  return null;
}

function googleAdsError(status: number, body: Json | null): PlatformError {
  const e = (body?.error ?? {}) as Json;
  const s = typeof e.status === "string" ? e.status : "";
  const code = failureCode(body);
  const msg = typeof e.message === "string" ? e.message.slice(0, 200) : `HTTP ${status}`;
  if (code === "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION") {
    return new PlatformError("GLIO's Google Cloud project only has Test access", "google_ads", "GOOGLE_ADS_TEST_ACCESS_ONLY", false);
  }
  if (status === 401 || s === "UNAUTHENTICATED" || (code && code.startsWith("OAUTH_TOKEN"))) {
    return new PlatformError("Google refused the sign-in (reconnect needed)", "google_ads", "GOOGLE_ADS_UNAUTHORIZED", false);
  }
  if (code === "CUSTOMER_NOT_ENABLED") return new PlatformError("This Google Ads account isn't enabled", "google_ads", "GOOGLE_ADS_ACCOUNT_NOT_ENABLED", false);
  if (status === 429 || s === "RESOURCE_EXHAUSTED" || code === "RESOURCE_EXHAUSTED" || code === "RESOURCE_TEMPORARILY_EXHAUSTED") {
    return new PlatformError("Google Ads quota reached; try later", "google_ads", "GOOGLE_ADS_RATE_LIMITED", true);
  }
  if (status === 403 || s === "PERMISSION_DENIED" || code === "USER_PERMISSION_DENIED" || code === "ACTION_NOT_PERMITTED") {
    return new PlatformError("Google refused access to this Google Ads account", "google_ads", "GOOGLE_ADS_FORBIDDEN", false);
  }
  if (status >= 500 || code === "INTERNAL_ERROR" || code === "DEADLINE_EXCEEDED" || code === "TRANSIENT_ERROR") {
    return new PlatformError(`Google Ads server error: ${msg}`, "google_ads", "GOOGLE_ADS_SERVER_ERROR", true);
  }
  return new PlatformError(`Google Ads rejected the request: ${msg}`, "google_ads", code ? `GOOGLE_ADS_${code}`.slice(0, 60) : "GOOGLE_ADS_REQUEST_FAILED", false);
}

function assertDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`Not a date: ${day}`);
}
/** int64 values come as JSON strings (proto3 JSON mapping); accept numbers too. */
function int64(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : String(v).trim();
  if (!/^\d+$/.test(s)) throw new PlatformError(`Not a whole number from Google Ads: ${String(v).slice(0, 40)}`, "google_ads", "GOOGLE_ADS_BAD_AMOUNT", false);
  return s;
}
function intOf(v: unknown): number | null {
  const s = int64(v);
  return s === null ? 0 : Number(s);
}
/** Conversions are doubles (fractional with data-driven attribution); kept to 4 decimals. Absent = 0. */
function conversions(v: unknown): string {
  if (v === undefined || v === null || v === "") return "0";
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new PlatformError(`Not a conversion count from Google Ads: ${String(v).slice(0, 40)}`, "google_ads", "GOOGLE_ADS_BAD_AMOUNT", false);
  return String(Math.round(n * 10_000) / 10_000);
}
/** Conversion value (a double in account currency) in the currency's decimals, rounded half-up; absent = 0. */
function valueOf(v: unknown, currency: string | null): string {
  if (v === undefined || v === null || v === "") return "0";
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new PlatformError(`Not a conversion value from Google Ads: ${String(v).slice(0, 40)}`, "google_ads", "GOOGLE_ADS_BAD_AMOUNT", false);
  const digits = currency ? minorUnitDigits(currency) : 2;
  // Through micro-units, so the rounding matches cost (6 decimals are what Google Ads stores).
  return microToDecimal(String(Math.round(n * 1_000_000)), currency, digits) ?? "0";
}
function withoutVolatile(body: Json): Json {
  const { requestId: _r, nextPageToken: _n, ...rest } = body;
  return rest;
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function str(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}
