import { createHmac } from "node:crypto";
import { minorUnitDigits } from "@glio/core";
import {
  type AccountTotals, type AccountTotalsRequest, type DailyMetricRow, type DailyReportRequest, type FetchLike,
  PlatformError, type ReportingConnector, type ReportPage,
} from "../types.ts";

/**
 * Meta Marketing API (Facebook + Instagram ads), READ-ONLY reporting (GLIO never writes to Meta).
 *
 * Verified against developers.facebook.com/documentation (read 2026-11-30; latest Graph API v27.0):
 *  - facebook-login/facebook-login-for-business: a CONFIGURATION (App Dashboard) fixes the token type,
 *    assets and permissions. "Business integration system user access tokens" are for "automated
 *    retrieval of ads insights", default to NEVER expire, need the authorization code grant
 *    (response_type=code, override_default_response_type=true, config_id replaces scope), and are
 *    exchanged at GET graph.facebook.com/v27.0/oauth/access_token?client_id&client_secret&code.
 *    The client removes the app in Business settings → Integrations → Connected apps.
 *  - facebook-login/guides/advanced/manual-flow: dialog https://www.facebook.com/v27.0/dialog/oauth
 *    ?client_id&redirect_uri&state (+ config_id); the code exchange must repeat the same redirect_uri.
 *  - marketing-api/get-started/authorization: reading other businesses' ad accounts needs ADVANCED
 *    access to ads_read (App Review, Business Verification). Before that, testers with a role on the
 *    app who fully control the client business can connect.
 *  - marketing-api/reference/system-user/assigned_ad_accounts: GET /{system-user-id}/assigned_ad_accounts.
 *  - marketing-api/reference/ad-account: account_id (numeric string; the node id is "act_<id>"), name,
 *    currency, timezone_name, account_status (1 = ACTIVE ...).
 *  - marketing-api/reference/ad-account/insights: GET /act_<id>/insights with level, time_range
 *    {since, until} (until = the last day, inclusive), time_increment (1 = per day), fields, limit;
 *    use_unified_attribution_setting=true "to get the same behavior as in the Ads Manager".
 *    spend is a numeric string in the account's currency; actions / action_values are lists of
 *    {action_type, value}; date_start / date_stop per row.
 *  - error-reference + insights/error-codes + overview/rate-limiting: errors are
 *    { error: { message, type, code, error_subcode, is_transient } }; 190 = invalid OAuth token;
 *    10 / 200 = permission; 4 / 17 / 613 / 80000-80014 = rate limits; 100 + 1504018 / 2 + 1504038 =
 *    request timed out (smaller range); 2 + 1504043 intermittent.
 *
 * Purchases: Meta lists several purchase action types. GLIO takes the first present of
 * META_PURCHASE_ACTION_TYPES (Meta's all-channel "omni_purchase" first) for both the count and the
 * value, and keeps the raw response; which one matches Ads Manager's "Purchases" column is checked on
 * the first real account (RUNBOOK). Meta omits an action type with no results, so a row without any
 * purchase action has 0 purchases.
 */

export const META_GRAPH_VERSION = "v27.0";
export const META_DIALOG_URL = `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`;
export const META_API_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
/** Days per insights request: keeps responses small (Meta allows longer ranges, but times out on big ones). */
export const META_MAX_DAYS = 31;
export const META_PURCHASE_ACTION_TYPES = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"] as const;
export const META_INSIGHTS_FIELDS = [
  "campaign_id", "campaign_name", "spend", "impressions", "clicks", "actions", "action_values", "account_currency", "date_start", "date_stop",
] as const;
const PAGE_LIMIT = 500;
const MAX_LIST_PAGES = 50;

export interface MetaToken {
  accessToken: string;
  /** Seconds, when Meta sends it; business integration system user tokens normally don't expire. */
  expiresIn: number | null;
}

export interface MetaAdAccount {
  /** The numeric account id (without "act_"). */
  externalId: string;
  name: string | null;
  currency: string | null;
  timezone: string | null;
  /** Meta's account_status (1 = active). */
  status: number | null;
}

export interface MetaConnectorOptions {
  fetch?: FetchLike;
  apiBase?: string;
  /**
   * The app secret, to sign each call with appsecret_proof (HMAC-SHA256 of the access token, keyed
   * with the app secret), so a leaked token can't be used without the secret. SERVER ONLY.
   */
  appSecret?: string;
}

type Json = Record<string, unknown>;

export class MetaConnector implements ReportingConnector {
  readonly platform = "meta" as const;
  readonly maxDaysPerRequest = META_MAX_DAYS;
  private readonly fetchImpl: FetchLike;
  private readonly apiBase: string;
  private readonly appSecret: string | null;
  private readonly nextLinks = new Map<string, string>();
  private readonly currencies = new Map<string, string | null>();

  constructor(opts: MetaConnectorOptions = {}) {
    this.fetchImpl = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.apiBase = opts.apiBase ?? META_API_BASE;
    this.appSecret = opts.appSecret ?? null;
  }

  /** Facebook Login for Business with a system-user-token configuration (code grant). */
  static authorizationUrl(args: { appId: string; configId: string; redirectUri: string; state: string }): string {
    const q = new URLSearchParams({
      client_id: args.appId, redirect_uri: args.redirectUri, state: args.state, config_id: args.configId,
      response_type: "code", override_default_response_type: "true",
    });
    return `${META_DIALOG_URL}?${q.toString()}`;
  }

  /** Server-to-server: the code for the token (Meta documents a GET; the secret never leaves the server). */
  async exchangeCode(args: { appId: string; appSecret: string; redirectUri: string; code: string }): Promise<MetaToken> {
    const q = new URLSearchParams({ client_id: args.appId, redirect_uri: args.redirectUri, client_secret: args.appSecret, code: args.code });
    let res;
    try {
      res = await this.fetchImpl(`${this.apiBase}/oauth/access_token?${q.toString()}`, { method: "GET", headers: { Accept: "application/json" } });
    } catch {
      throw new PlatformError("Could not reach Meta's sign-in service", "meta", "META_NETWORK", true);
    }
    const body = (await res.json().catch(() => null)) as Json | null;
    if (res.status !== 200 || !body || body.error) {
      const err = errorFrom(res.status, body);
      if (err.retryable) throw err;
      throw new PlatformError(`Meta refused the token request (${err.code})`, "meta", "META_TOKEN_FAILED", false);
    }
    const accessToken = str(body.access_token);
    if (!accessToken) throw new PlatformError("Meta's token response is missing the token", "meta", "META_TOKEN_FAILED", false);
    const expiresIn = Number(body.expires_in);
    return { accessToken, expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : null };
  }

  /**
   * What Meta says about a token (facebook-login/guides/advanced/manual-flow → Inspecting Access Tokens):
   * GET /debug_token?input_token=<token>&access_token=<app id>|<app secret> (an app token, server-side
   * only). `expires_at` 0 = no time-based expiry (Meta: Standard-access Marketing API apps and system
   * users get tokens that "do not expire based on time"). Never logged.
   */
  async inspectToken(args: { appId: string; appSecret: string; token: string }): Promise<{ type: string | null; valid: boolean; expiresAt: Date | null }> {
    const q = new URLSearchParams({ input_token: args.token, access_token: `${args.appId}|${args.appSecret}` });
    let res;
    try {
      res = await this.fetchImpl(`${this.apiBase}/debug_token?${q.toString()}`, { method: "GET", headers: { Accept: "application/json" } });
    } catch {
      throw new PlatformError("Could not reach Meta", "meta", "META_NETWORK", true);
    }
    const body = (await res.json().catch(() => null)) as Json | null;
    if (res.status !== 200 || !body || body.error) throw errorFrom(res.status, body);
    const data = (body.data ?? {}) as Json;
    const exp = Number(data.expires_at);
    return {
      type: str(data.type),
      valid: data.is_valid === true,
      expiresAt: Number.isFinite(exp) && exp > 0 ? new Date(exp * 1000) : null,
    };
  }

  /**
   * Web-login user tokens are short-lived (1-2 hours); swap one for a long-lived token (about 60 days,
   * or no time-based expiry for Standard-access Marketing API apps): GET /oauth/access_token
   * ?grant_type=fb_exchange_token&client_id&client_secret&fb_exchange_token (get-long-lived).
   */
  async longLivedUserToken(args: { appId: string; appSecret: string; token: string }): Promise<MetaToken> {
    const q = new URLSearchParams({ grant_type: "fb_exchange_token", client_id: args.appId, client_secret: args.appSecret, fb_exchange_token: args.token });
    let res;
    try {
      res = await this.fetchImpl(`${this.apiBase}/oauth/access_token?${q.toString()}`, { method: "GET", headers: { Accept: "application/json" } });
    } catch {
      throw new PlatformError("Could not reach Meta's sign-in service", "meta", "META_NETWORK", true);
    }
    const body = (await res.json().catch(() => null)) as Json | null;
    if (res.status !== 200 || !body || body.error) {
      const err = errorFrom(res.status, body);
      if (err.retryable) throw err;
      throw new PlatformError(`Meta refused the long-lived token request (${err.code})`, "meta", "META_TOKEN_FAILED", false);
    }
    const accessToken = str(body.access_token);
    if (!accessToken) throw new PlatformError("Meta's token response is missing the token", "meta", "META_TOKEN_FAILED", false);
    const expiresIn = Number(body.expires_in);
    return { accessToken, expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : null };
  }

  /**
   * After the code exchange: a USER token is swapped for a long-lived one; then Meta is asked when the
   * token stops working (null = no time-based expiry). A system-user token is kept as it is.
   */
  async keepableToken(args: { appId: string; appSecret: string; token: string }): Promise<{ accessToken: string; type: string | null; expiresAt: Date | null }> {
    let accessToken = args.token;
    let info = await this.inspectToken({ ...args, token: accessToken });
    if (info.type === "USER") {
      accessToken = (await this.longLivedUserToken({ ...args, token: accessToken })).accessToken;
      info = await this.inspectToken({ ...args, token: accessToken });
    }
    if (!info.valid) throw new PlatformError("Meta says the new token isn't valid", "meta", "META_TOKEN_FAILED", false);
    return { accessToken, type: info.type, expiresAt: info.expiresAt };
  }

  /**
   * The ad accounts the client business assigned to GLIO. A business integration system user token
   * is a system user: its accounts are /{system-user-id}/assigned_ad_accounts. With a USER token
   * configuration (an agency's own team, before App Review) Meta refuses that path (as a bad request
   * or a permission error): the user's own /me/adaccounts are listed instead.
   */
  async listAdAccounts(accessToken: string): Promise<MetaAdAccount[]> {
    const fields = "account_id,name,currency,timezone_name,account_status";
    const me = await this.get(accessToken, `${this.apiBase}/me?fields=id`);
    const id = str(me.id);
    if (!id) throw new PlatformError("Meta didn't return who signed in", "meta", "META_BAD_RESPONSE", false);
    let list: Json[];
    try {
      list = await this.all(accessToken, `${this.apiBase}/${encodeURIComponent(id)}/assigned_ad_accounts?fields=${fields}&limit=100`);
    } catch (err) {
      if (!(err instanceof PlatformError) || (err.code !== "META_BAD_REQUEST" && err.code !== "META_FORBIDDEN")) throw err;
      list = await this.all(accessToken, `${this.apiBase}/me/adaccounts?fields=${fields}&limit=100`);
    }
    const out = new Map<string, MetaAdAccount>();
    for (const a of list) {
      const accountId = str(a.account_id) ?? str(a.id)?.replace(/^act_/, "") ?? null;
      if (!accountId || !/^\d+$/.test(accountId) || out.has(accountId)) continue;
      const currency = str(a.currency);
      const status = Number(a.account_status);
      out.set(accountId, {
        externalId: accountId, name: str(a.name), currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
        timezone: str(a.timezone_name), status: Number.isInteger(status) ? status : null,
      });
    }
    return [...out.values()];
  }

  async fetchDailyReportPage(req: DailyReportRequest): Promise<ReportPage> {
    const requestParams = {
      level: "campaign",
      time_range: JSON.stringify({ since: req.dateFrom, until: req.dateTo }),
      time_increment: "1",
      fields: META_INSIGHTS_FIELDS.join(","),
      use_unified_attribution_setting: "true",
      limit: String(PAGE_LIMIT),
    };
    const key = `${req.externalAccountId}|${req.dateFrom}|${req.dateTo}`;
    const path = `/act_${encodeURIComponent(req.externalAccountId)}/insights`;
    let url: string;
    if (req.page === 1) url = `${this.apiBase}${path}?${new URLSearchParams(requestParams).toString()}`;
    else {
      const next = this.nextLinks.get(`${key}|${req.page}`);
      if (!next) throw new Error(`No next page ${req.page} for this Meta insights request`);
      url = next;
    }
    const body = await this.get(req.accessToken, url);
    const currency = await this.currency(req.accessToken, req.externalAccountId, body);
    const rows: DailyMetricRow[] = [];
    for (const r of arr(body.data) as Json[]) {
      const id = str(r.campaign_id);
      const date = str(r.date_start);
      if (!id || !date || date < req.dateFrom || date > req.dateTo) continue;
      const purchase = purchaseOf(r);
      rows.push({
        level: "campaign", entityId: id, entityName: str(r.campaign_name), date,
        spend: money(r.spend, currency),
        impressions: int(r.impressions),
        clicks: int(r.clicks),
        conversions: purchase.count,
        purchaseValue: money(purchase.value, currency) ?? "0",
      });
    }
    const next = str((body.paging as Json | undefined)?.next);
    if (next) this.nextLinks.set(`${key}|${req.page + 1}`, this.safeLink(next));
    return {
      endpoint: "/act_{ad_account_id}/insights",
      requestParams: { ...requestParams, page: req.page },
      payload: body,
      hashBasis: withoutPaging(body),
      page: req.page,
      totalPages: next ? req.page + 1 : req.page,
      rows,
    };
  }

  /** Meta's own totals for the whole account and range (level=account, one row). */
  async fetchAccountTotals(req: AccountTotalsRequest): Promise<AccountTotals> {
    const requestParams = {
      level: "account",
      time_range: JSON.stringify({ since: req.dateFrom, until: req.dateTo }),
      fields: "spend,impressions,clicks,actions,action_values,account_currency",
      use_unified_attribution_setting: "true",
    };
    const path = `/act_${encodeURIComponent(req.externalAccountId)}/insights`;
    const body = await this.get(req.accessToken, `${this.apiBase}${path}?${new URLSearchParams(requestParams).toString()}`);
    const currency = await this.currency(req.accessToken, req.externalAccountId, body);
    const row = (arr(body.data)[0] as Json | undefined) ?? null;
    const purchase = row ? purchaseOf(row) : null;
    return {
      endpoint: "/act_{ad_account_id}/insights",
      requestParams, payload: body, hashBasis: withoutPaging(body),
      empty: !row,
      spend: row ? money(row.spend, currency) : null,
      impressions: row ? int(row.impressions) : null,
      clicks: row ? int(row.clicks) : null,
      conversions: purchase ? purchase.count : null,
      purchaseValue: purchase ? (money(purchase.value, currency) ?? "0") : null,
    };
  }

  /** The account currency: from the insights rows, else the ad account itself (empty ranges). */
  private async currency(accessToken: string, accountId: string, body: Json): Promise<string | null> {
    const fromRows = str((arr(body.data)[0] as Json | undefined)?.account_currency);
    if (fromRows) {
      this.currencies.set(accountId, fromRows);
      return fromRows;
    }
    if (this.currencies.has(accountId)) return this.currencies.get(accountId)!;
    if (arr(body.data).length === 0) return null;
    const acc = await this.get(accessToken, `${this.apiBase}/act_${encodeURIComponent(accountId)}?fields=currency`);
    const c = str(acc.currency);
    this.currencies.set(accountId, c);
    return c;
  }

  private async all(accessToken: string, first: string): Promise<Json[]> {
    const out: Json[] = [];
    let url: string | null = first;
    for (let i = 0; url && i < MAX_LIST_PAGES; i++) {
      const body = await this.get(accessToken, url);
      out.push(...(arr(body.data) as Json[]));
      const next = str((body.paging as Json | undefined)?.next);
      url = next ? this.safeLink(next) : null;
    }
    return out;
  }

  /** Never send the token anywhere but Meta's Graph API host. */
  private safeLink(link: string): string {
    if (!/^https:\/\/graph\.facebook\.com\//.test(link) && !link.startsWith(`${this.apiBase}/`)) {
      throw new PlatformError("Meta returned a next-page link to another host", "meta", "META_BAD_RESPONSE", false);
    }
    return link;
  }

  private async get(accessToken: string, url: string): Promise<Json> {
    const u = new URL(url);
    u.searchParams.delete("access_token"); // Meta's next links repeat the token; it is sent in the header instead.
    u.searchParams.delete("appsecret_proof");
    if (this.appSecret) u.searchParams.set("appsecret_proof", appSecretProof(accessToken, this.appSecret));
    let res;
    try {
      res = await this.fetchImpl(u.toString(), { method: "GET", headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
    } catch {
      throw new PlatformError("Could not reach Meta", "meta", "META_NETWORK", true);
    }
    const body = (await res.json().catch(() => null)) as Json | null;
    if (res.status !== 200 || !body || body.error) throw errorFrom(res.status, body);
    return body;
  }
}

/** HMAC-SHA256 of the access token keyed with the app secret, hex (Graph API "appsecret_proof"). */
export function appSecretProof(accessToken: string, appSecret: string): string {
  return createHmac("sha256", appSecret).update(accessToken).digest("hex");
}

/** The first purchase action type present on a row: its count and value (as sent). */
export function purchaseOf(row: Json): { type: string | null; count: string; value: string | null } {
  const actions = arr(row.actions) as Json[];
  const values = arr(row.action_values) as Json[];
  for (const type of META_PURCHASE_ACTION_TYPES) {
    const a = actions.find((x) => x.action_type === type);
    const v = values.find((x) => x.action_type === type);
    if (a || v) return { type, count: decimalText(a?.value) ?? "0", value: decimalText(v?.value) };
  }
  return { type: null, count: "0", value: null };
}

/**
 * A money string in the currency's own decimals, rounded half-up (Meta may send purchase values with
 * more decimals than the currency has; Ads Manager shows the currency's decimals). The exact value
 * stays in the archived raw payload. null = not provided.
 */
export function money(value: unknown, currency: string | null): string | null {
  const text = decimalText(value);
  if (text === null) return null;
  const digits = currency ? minorUnitDigits(currency) : 2;
  const [whole = "0", fraction = ""] = text.split(".");
  const scaled = BigInt(whole + fraction.padEnd(digits + 1, "0").slice(0, digits + 1));
  const minor = (scaled + 5n) / 10n;
  if (digits === 0) return minor.toString();
  const s = minor.toString().padStart(digits + 1, "0");
  return `${s.slice(0, -digits)}.${s.slice(-digits)}`;
}

function decimalText(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const text = typeof v === "number" ? (Number.isFinite(v) && !/e/i.test(String(v)) ? String(v) : "") : String(v).trim();
  if (!/^\d+(\.\d+)?$/.test(text)) throw new PlatformError(`Not an amount Meta should send: ${String(v)}`.slice(0, 120), "meta", "META_BAD_AMOUNT", false);
  return text;
}

function errorFrom(status: number, body: Json | null): PlatformError {
  const e = (body?.error ?? null) as Json | null;
  const code = Number(e?.code);
  const sub = Number(e?.error_subcode);
  const msg = typeof e?.message === "string" ? e.message.slice(0, 200) : `HTTP ${status}`;
  if (code === 190 || code === 102) return new PlatformError("Meta refused the sign-in (reconnect needed)", "meta", "META_UNAUTHORIZED", false);
  if (code === 4 || code === 17 || code === 613 || (code >= 80000 && code <= 80014)) {
    return new PlatformError("Meta's rate limit was reached", "meta", "META_RATE_LIMITED", true);
  }
  if ((code === 100 && sub === 1504018) || (code === 2 && sub === 1504038)) {
    return new PlatformError("Meta's report timed out; use a shorter range", "meta", "META_TIMEOUT", true);
  }
  if (code === 10 || code === 200 || (code === 100 && sub === 3191001)) {
    return new PlatformError("Meta refused access to this ad account", "meta", "META_FORBIDDEN", false);
  }
  if (code === 100) return new PlatformError(`Meta rejected the request: ${msg}`, "meta", "META_BAD_REQUEST", false);
  if (e?.is_transient === true || code === 1 || code === 2 || status >= 500) {
    return new PlatformError(`Meta server error: ${msg}`, "meta", "META_SERVER_ERROR", true);
  }
  return new PlatformError(`Meta request failed: ${msg}`, "meta", Number.isFinite(code) ? `META_${code}` : "META_HTTP_ERROR", false);
}

function withoutPaging(body: Json): Json {
  const { paging: _ignored, ...rest } = body;
  return rest;
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function str(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}
function int(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}
