import { type FetchLike, PlatformError } from "../types.ts";
import { utcOffsetFor } from "../zid/connector.ts";

/**
 * Salla (Saudi e-commerce platform), READ-ONLY: store details and the order list (ADR-073).
 *
 * Verified against Salla's developer docs (docs.salla.dev, read 2026-12-10):
 *  - authorization.md: OAuth 2.0 authorization code ("Custom Mode": the app's Callback URL
 *    receives ?code&scope&state). Authorize https://accounts.salla.sa/oauth2/auth, token and
 *    refresh POST https://accounts.salla.sa/oauth2/token. `offline_access` must be requested to
 *    get a refresh token. Response { access_token, expires (seconds), refresh_token, scope,
 *    token_type }; the refresh response names the lifetime `expires_in`. Easy Mode (tokens pushed
 *    to a webhook in `app.store.authorize`) is not used: see ADR-073.
 *    Lifetimes: access token 14 days; refresh token 1 month and SINGLE USE: every refresh returns
 *    a new one. Using a refresh token twice revokes every token and the merchant must reinstall,
 *    so refreshing is serialised by the caller (refreshSallaTokensIfDue locks the row).
 *  - The token endpoint's body encoding is not spelled out. The tokens are Ory Hydra tokens
 *    ("ory_at_…"), and Hydra follows RFC 6749: application/x-www-form-urlencoded, as sent here.
 *  - merchants/store-info.md: GET /store/info -> { data: { id, name, currency, … } }. It names no
 *    scope and has NO time zone. TODO(salla): record the scope the first connection needs
 *    (a missing scope answers 401 "The access token should have access to one of those scopes: X").
 *  - orders/list.md: GET /orders (scope orders.read). Query from_date / to_date (yyyy-mm-dd,
 *    "created after / before"), page, per_page (30 is the maximum). Pages must be read in order
 *    (skipping one returns empty) within 15 minutes. Response { status, success, data: [...],
 *    pagination: { count, total, perPage, currentPage, totalPages, links: { next } } }.
 *    Each order: id, reference_id, total { amount (DECIMAL, major units), currency },
 *    exchange_rate { base_currency, exchange_currency, rate }, date { date "2026-08-02
 *    18:08:47.000000", timezone "Asia/Riyadh" }, status { slug }, source,
 *    payment_actions.refund_action { refund_amount { amount, currency }, pending_refund_amount }.
 *  - order-status/list-order-statuses.md: slugs payment_pending, waiting_for_payment_confirmation,
 *    payment_failed, in_progress, under_review, completed, delivering, delivered, shipped,
 *    canceled, restored, restoring.
 *  - rate-limiting.md: 120 / 360 / 720 requests a minute by plan, then 1 a second (leaky bucket);
 *    429 with Retry-After. responses.md: errors { status, success: false, error: { code, message } };
 *    an expired, revoked or uninstalled token answers 401 "The access token is invalid".
 *
 * NOT settled by the docs (TODO(salla), verified on the demo store, RUNBOOK):
 *  - whether from_date / to_date are inclusive and in which time zone (store time or UTC). So GLIO
 *    asks for the day before to the day after (from_date = day − 1, to_date = day + 1), then places
 *    every order on its day from the order's own date and time zone and keeps only that day's
 *    (ADR-074). Asking for the day alone would lose the orders just after midnight for good if
 *    Salla's filter used UTC days: neither day's request would keep them.
 *  - what refund_amount means exactly. It is kept (amounts only) and flags an order as partly
 *    refunded; it is never deducted.
 *
 * Personal data: the list includes the customer's name, mobile, email, gender, birthday, city and
 * profile URLs, item names, and payment references. They are dropped here (redactSallaOrder).
 */

export const SALLA_ACCOUNTS_BASE = "https://accounts.salla.sa";
export const SALLA_API_BASE = "https://api.salla.dev/admin/v2";
export const SALLA_ORDERS_ENDPOINT = "/orders";
export const SALLA_PAGE_SIZE = 30;
/** Safety stop: 100 pages × 30 = 3,000 orders in the three days asked for one store day. */
export const SALLA_MAX_PAGES = 100;
/** Every Salla call gives up after this long, so one stuck request can't use up a whole job's time. */
export const SALLA_TIMEOUT_MS = 15_000;
/** Requested on the permission page; the store's other scopes are those ticked in the Partners dashboard. */
export const SALLA_SCOPE = "offline_access";

export interface SallaTokens {
  accessToken: string;
  refreshToken: string;
  /** The scopes Salla says it granted (token response `scope`), for diagnostics only; not stored. */
  grantedScope?: string | null;
  /** Lifetime of the access token in seconds, as returned. */
  expiresIn: number | null;
}

export interface SallaStore {
  externalId: string;
  name: string | null;
  /** Salla's store details have no time zone; every order carries its own. */
  timezone: string | null;
  currency: string | null;
}

/** An order with everything personal removed: exactly the fields GLIO computes from. */
export interface SallaRedactedOrder {
  id: string;
  reference_id: string | null;
  /** Salla's local date-time, e.g. "2026-08-02 18:08:47.000000", and its IANA time zone. */
  date: string | null;
  timezone: string | null;
  status: string | null;
  total: string | null;
  currency: string | null;
  exchange_base_currency: string | null;
  exchange_currency: string | null;
  exchange_rate: string | null;
  refund_amount: string | null;
  refund_currency: string | null;
  pending_refund_amount: string | null;
  source: string | null;
}

export interface SallaOrdersDay {
  endpoint: string;
  requestParams: Record<string, string>;
  pages: number;
  totalReported: number | null;
  /** Orders the API returned for the day that belong to another store day (dropped). */
  outsideDay: number;
  orders: SallaRedactedOrder[];
}

export interface SallaConnectorOptions {
  fetch?: FetchLike;
}

export class SallaConnector {
  private readonly fetchImpl: FetchLike;

  constructor(opts: SallaConnectorOptions = {}) {
    this.fetchImpl = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  }

  static authorizationUrl(args: { clientId: string; redirectUri: string; state: string }): string {
    const q = new URLSearchParams({
      client_id: args.clientId, response_type: "code", redirect_uri: args.redirectUri, scope: SALLA_SCOPE, state: args.state,
    });
    return `${SALLA_ACCOUNTS_BASE}/oauth2/auth?${q.toString()}`;
  }

  exchangeCode(args: { clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<SallaTokens> {
    return this.token({
      grant_type: "authorization_code", client_id: args.clientId, client_secret: args.clientSecret,
      redirect_uri: args.redirectUri, scope: SALLA_SCOPE, code: args.code,
    });
  }

  /** Single use: the returned refresh token replaces the old one, which is dead from now on. */
  refresh(args: { clientId: string; clientSecret: string; refreshToken: string }): Promise<SallaTokens> {
    return this.token({
      grant_type: "refresh_token", refresh_token: args.refreshToken, client_id: args.clientId, client_secret: args.clientSecret,
    });
  }

  private async token(form: Record<string, string>): Promise<SallaTokens> {
    let res;
    try {
      res = await this.fetchImpl(`${SALLA_ACCOUNTS_BASE}/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(SALLA_TIMEOUT_MS),
      });
    } catch {
      // Not retryable here: if Salla used a refresh token but the answer was lost, an immediate retry would reuse it.
      throw new PlatformError("Could not reach Salla's sign-in service", "salla", "SALLA_NETWORK", false);
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    // A refresh is never retried at once (see above). Salla being busy or down is NOT a refused token: the
    // store keeps its status and the next daily run tries again (ADR-074). If Salla had in fact used the
    // token, that try is refused and the store is then marked for reconnecting, as it would be now.
    if (res.status === 429 || res.status >= 500) {
      throw new PlatformError(`Salla's token endpoint answered HTTP ${res.status}`, "salla", "SALLA_TOKEN_UNAVAILABLE", false);
    }
    if (res.status !== 200 || !body) {
      // Wrong app keys or callback URL, a used/expired code, or a refresh token already used (invalid_grant).
      throw new PlatformError(`Salla's token endpoint refused the request (HTTP ${res.status})`, "salla", "SALLA_TOKEN_FAILED", false);
    }
    const accessToken = str(body.access_token);
    const refreshToken = str(body.refresh_token);
    if (!accessToken || !refreshToken) {
      throw new PlatformError("Salla's token response is missing a token (was offline_access granted?)", "salla", "SALLA_TOKEN_FAILED", false);
    }
    return {
      accessToken, refreshToken, expiresIn: lifetimeSeconds(body.expires_in ?? body.expires),
      grantedScope: str(body.scope),
    };
  }

  async getStore(tokens: SallaTokens): Promise<SallaStore> {
    const body = await this.get(tokens, "/store/info", {});
    const data = body.data as Record<string, unknown> | undefined;
    const id = data?.id;
    if (!data || id === undefined || id === null || String(id).trim() === "") {
      throw new PlatformError("Salla did not return the store id", "salla", "SALLA_NO_STORE", false);
    }
    const currency = str(data.currency);
    return {
      externalId: String(id), name: str(data.name), timezone: null,
      currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
    };
  }

  /** Every order CREATED on one store day (`day` in `timeZone`), redacted. */
  async ordersForDay(tokens: SallaTokens, day: string, timeZone: string): Promise<SallaOrdersDay> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(`${day}T00:00:00Z`))) throw new Error(`Bad day: ${day}`);
    // The day before to the day after, whatever Salla's filter means (see the header); then only the day's orders are kept.
    const base = { from_date: shiftDay(day, -1), to_date: shiftDay(day, 1), per_page: String(SALLA_PAGE_SIZE) };
    const all: SallaRedactedOrder[] = [];
    let totalReported: number | null = null;
    let page = 1;
    for (; ; page++) {
      if (page > SALLA_MAX_PAGES) throw new PlatformError(`More than ${SALLA_MAX_PAGES} pages of orders in one day`, "salla", "SALLA_TOO_MANY_ORDERS", false);
      const body = await this.get(tokens, SALLA_ORDERS_ENDPOINT, { ...base, page: String(page) });
      const list = Array.isArray(body.data) ? (body.data as Array<Record<string, unknown>>) : null;
      const pagination = body.pagination as Record<string, unknown> | undefined;
      const totalPages = Number(pagination?.totalPages);
      if (!list || !pagination || !Number.isInteger(totalPages)) {
        throw new PlatformError("Salla's order list response has no data array or pagination", "salla", "SALLA_BAD_RESPONSE", false);
      }
      const total = Number(pagination.total);
      if (Number.isInteger(total)) totalReported = total;
      all.push(...list.map(redactSallaOrder));
      if (list.length === 0 || page >= totalPages) break;
    }
    // The same order twice (pages shifting while new orders arrive) would double count it.
    const unique = [...new Map(all.map((o) => [o.id, o])).values()];
    const orders = unique.filter((o) => storeDayOf(o, timeZone) === day);
    return { endpoint: SALLA_ORDERS_ENDPOINT, requestParams: base, pages: page, totalReported, outsideDay: unique.length - orders.length, orders };
  }

  private async get(tokens: SallaTokens, path: string, query: Record<string, string>): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams(query).toString();
    let res;
    try {
      res = await this.fetchImpl(`${SALLA_API_BASE}${path}${qs ? `?${qs}` : ""}`, {
        method: "GET",
        headers: { Accept: "application/json", "Accept-Language": "en", Authorization: `Bearer ${tokens.accessToken}` },
        signal: AbortSignal.timeout(SALLA_TIMEOUT_MS),
      });
    } catch {
      throw new PlatformError("Could not reach Salla", "salla", "SALLA_NETWORK", true);
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.status !== 200) {
      const message = str((body?.error as Record<string, unknown> | undefined)?.message) ?? "";
      // responses.md case 4: "The access token should have access to one of those scopes: orders.read".
      const scope = /scopes?:\s*([a-z_.]+(?:\s*,\s*[a-z_.]+)*)/i.exec(message)?.[1];
      if (res.status === 401 && scope) {
        throw new PlatformError(`Salla: the app lacks the scope ${scope} for ${path}`, "salla", "SALLA_SCOPE_MISSING", false);
      }
      const e = statusError(res.status);
      // Salla's own error object (code, message; never a token) goes into the log line, to tell a
      // revoked token from a refused scope or a blocked app without guessing.
      const detail = body?.error === undefined ? "" : `; salla: ${JSON.stringify(body.error).slice(0, 300)}`;
      e.message = `${e.message} (${path}${detail})`;
      throw e;
    }
    if (!body || typeof body !== "object" || body.success !== true) {
      throw new PlatformError("Salla returned an unreadable response", "salla", "SALLA_BAD_RESPONSE", false);
    }
    return body;
  }
}

/** Keep only what the figures need. Never customer, items, URLs or payment references. */
export function redactSallaOrder(o: Record<string, unknown>): SallaRedactedOrder {
  const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : undefined);
  const date = obj(o.date);
  const total = obj(o.total);
  const rate = obj(o.exchange_rate);
  const refund = obj(obj(o.payment_actions)?.refund_action);
  const refundAmount = obj(refund?.refund_amount);
  // The id de-duplicates the pages: orders without one would collapse into one and be under-counted.
  const id = typeof o.id === "number" && Number.isFinite(o.id) ? String(o.id) : str(o.id);
  if (!id) throw new PlatformError("Salla returned an order without an id", "salla", "SALLA_BAD_RESPONSE", false);
  return {
    id,
    reference_id: num(o.reference_id),
    date: str(date?.date),
    timezone: str(date?.timezone),
    status: str(obj(o.status)?.slug),
    total: num(total?.amount),
    currency: str(total?.currency)?.toUpperCase() ?? null,
    exchange_base_currency: str(rate?.base_currency),
    exchange_currency: str(rate?.exchange_currency),
    exchange_rate: num(rate?.rate),
    refund_amount: num(refundAmount?.amount),
    refund_currency: str(refundAmount?.currency),
    pending_refund_amount: num(refund?.pending_refund_amount),
    source: str(o.source),
  };
}

/**
 * The store day (yyyy-mm-dd in `storeTimeZone`) an order was created on, from Salla's local
 * date-time and its time zone. Refuses (SALLA_BAD_DATE) rather than guess when either is missing
 * or unreadable.
 */
export function storeDayOf(o: Pick<SallaRedactedOrder, "id" | "date" | "timezone">, storeTimeZone: string): string {
  const m = o.date ? /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(o.date) : null;
  const refuse = () => new PlatformError(`Order ${o.id}: unreadable date "${o.date ?? ""}" (${o.timezone ?? "no time zone"})`, "salla", "SALLA_BAD_DATE", false);
  if (!m || !o.timezone) throw refuse();
  if (o.timezone === storeTimeZone) return m[1]!;
  let offset: string;
  try {
    offset = utcOffsetFor(o.timezone, m[1]!);
  } catch {
    throw refuse(); // not a time zone Intl knows
  }
  const instant = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}${offset.slice(0, 3)}:${offset.slice(3)}`);
  if (!Number.isFinite(instant)) throw refuse();
  return new Intl.DateTimeFormat("en-CA", { timeZone: storeTimeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(instant));
}

/** yyyy-mm-dd plus `n` calendar days (UTC arithmetic, no time zone involved). */
function shiftDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Salla's "expires": seconds of lifetime (Custom Mode); a unix timestamp would be read as such. */
function lifetimeSeconds(v: unknown, nowMs = Date.now()): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 1_000_000_000) {
    const left = Math.floor(n - nowMs / 1000);
    return left > 0 ? left : null;
  }
  return Math.floor(n);
}

function statusError(status: number): PlatformError {
  if (status === 401) return new PlatformError("Salla refused the store's sign-in (reconnect needed)", "salla", "SALLA_UNAUTHORIZED", false);
  if (status === 403) return new PlatformError("Salla refused access (blocked or not allowed)", "salla", "SALLA_FORBIDDEN", false);
  if (status === 429) return new PlatformError("Salla rate limit reached", "salla", "SALLA_RATE_LIMITED", true);
  if (status >= 500) return new PlatformError(`Salla server error ${status}`, "salla", "SALLA_SERVER_ERROR", true);
  return new PlatformError(`Salla returned HTTP ${status}`, "salla", "SALLA_HTTP_ERROR", false);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** A number as Salla wrote it (JSON number or numeric string), as a string; anything else null. */
function num(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return v.trim();
  return null;
}
