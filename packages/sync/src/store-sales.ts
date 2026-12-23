import {
  PlatformError, type RedactedOrder, SALLA_ORDERS_ENDPOINT, type SallaConnector, type SallaRedactedOrder, type SallaStore, type SallaTokens,
  ZID_ORDERS_ENDPOINT, type ZidConnector, type ZidStore, type ZidTokens, utcOffsetFor,
} from "@glio/connectors";
import { MoneyError, addDays, decimalToMinor, minorUnitDigits, sha256OfJson, todayIn } from "@glio/core";
import { withRetry, defaultRetry, type RetryOptions } from "./retry.ts";
import type { SecretStore } from "./secrets.ts";
import type { SqlExecutor } from "./sql.ts";

/**
 * Store sales (Zid, ADR-039, and Salla, ADR-073; read-only; migrations 0020 and 0038).
 *
 * Zid — what counts, per store day (by order CREATION time in the store's time zone):
 *  - cancelled: order status canceled/cancelled, or payment voided. Not a sale.
 *  - orders / gross sales: every other order, at its order total (as Zid reports it:
 *    including VAT and shipping), whether paid yet or not (e.g. cash on delivery).
 *  - refunded: among those, payment refunded or status reversed (the full total).
 *  - partially refunded: status partially_reversed; counted, NOT deducted (Zid's list
 *    does not say how much was returned).
 *  - net sales = gross − refunded.
 * A refund is counted on the day the order was created, so re-syncing recent days
 * (the daily job does the last 30) picks up later cancellations and refunds.
 * Salla's rules: aggregateSallaDay.
 */

export const STORE_DEFAULT_TIMEZONE = "Asia/Riyadh";
/** Refresh well before the 1-year refresh token expires (Zid: "about every 10 months"). */
export const STORE_REFRESH_AFTER_DAYS = 30;
/**
 * Salla: the access token lives 14 days and the (single-use) refresh token 1 month. Refresh weekly,
 * or sooner when the access token has under 5 days left, so a few missed daily runs never lose the store.
 */
export const SALLA_REFRESH_AFTER_DAYS = 7;
export const SALLA_REFRESH_BEFORE_EXPIRY_DAYS = 5;
export const STORE_MAX_DAYS = 92;
/** `payload.kind` of an archived today-so-far order list (provisional; never in store_sales_daily or a report). */
export const STORE_TODAY_KIND = "today_so_far";

export interface StoreDayFigures {
  currency: string;
  orders: number;
  grossMinor: bigint;
  cancelledOrders: number;
  refundedOrders: number;
  refundedMinor: bigint;
  partiallyRefundedOrders: number;
  netMinor: bigint;
}

const CANCELLED = new Set(["canceled", "cancelled"]);

/** Pure: one day's redacted orders → figures. Throws rather than guess (mixed currency, missing total). */
export function aggregateStoreDay(orders: RedactedOrder[], fallbackCurrency: string | null): StoreDayFigures | null {
  const currency = (fallbackCurrency ?? orders.find((o) => o.currency_code)?.currency_code ?? null)?.toUpperCase() ?? null;
  if (!currency) return null; // no orders and the store's currency is unknown: nothing to record
  const f: StoreDayFigures = {
    currency, orders: 0, grossMinor: 0n, cancelledOrders: 0, refundedOrders: 0, refundedMinor: 0n, partiallyRefundedOrders: 0, netMinor: 0n,
  };
  for (const o of orders) {
    const status = (o.status ?? "").toLowerCase();
    const payment = (o.payment_status ?? "").toLowerCase();
    if (CANCELLED.has(status) || payment === "voided") {
      f.cancelledOrders += 1;
      continue;
    }
    let total: bigint;
    if (o.currency_code && o.currency_code.toUpperCase() !== currency) {
      // Shown to the customer in another currency (e.g. KWD): count what the store actually charged,
      // in the store's currency, as Zid states it. Never converted by GLIO.
      if (o.transaction_amount === null || !mentionsCurrency(o.transaction_amount_string, currency)) {
        throw new PlatformError(`Order ${o.id} is in ${o.currency_code}, the store reports in ${currency}`, "zid", "ZID_MIXED_CURRENCY", false);
      }
      total = storeAmountToMinor(o.transaction_amount, currency, o.id, o.transaction_amount_string);
    } else {
      if (o.order_total === null) throw new PlatformError(`Order ${o.id} has no total`, "zid", "ZID_MISSING_TOTAL", false);
      total = storeAmountToMinor(o.order_total, currency, o.id, o.order_total_string);
    }
    f.orders += 1;
    f.grossMinor += total;
    if (payment === "refunded" || status === "reversed") {
      f.refundedOrders += 1;
      f.refundedMinor += total;
    } else if (status === "partially_reversed") {
      f.partiallyRefundedOrders += 1;
    }
  }
  f.netMinor = f.grossMinor - f.refundedMinor;
  return f;
}

/** Salla order status slugs (order-status/list-order-statuses.md). Anything else is refused. */
export const SALLA_STATUSES = new Set([
  "payment_pending", "waiting_for_payment_confirmation", "payment_failed", "in_progress", "under_review",
  "completed", "delivering", "delivered", "shipped", "canceled", "restored", "restoring",
]);
const SALLA_NOT_A_SALE = new Set(["canceled", "payment_failed"]);

/**
 * Pure: one Salla store day's redacted orders → figures (ADR-073). Throws rather than guess.
 *  - cancelled: status canceled, or payment_failed (the payment never reached the merchant). Not a sale.
 *  - orders / gross sales: every other order at its total (Salla's total.amount, decimal major units),
 *    paid or not yet (payment_pending, waiting_for_payment_confirmation, cash on delivery), as with Zid.
 *  - refunded: status restored (returned to the store): the full total is deducted.
 *  - partially refunded: status restoring (return under way), or any other order whose refund_amount is
 *    above zero. Counted, NOT deducted (Salla's list doesn't say what was returned).
 *  - refused: an unknown status, a missing total, an order in another currency than the store's
 *    (never converted), or an amount with more decimals than the currency has.
 */
export function aggregateSallaDay(orders: SallaRedactedOrder[], storeCurrency: string | null): StoreDayFigures | null {
  const currency = (storeCurrency ?? orders.find((o) => o.currency)?.currency ?? null)?.toUpperCase() ?? null;
  if (!currency) return null;
  const f: StoreDayFigures = {
    currency, orders: 0, grossMinor: 0n, cancelledOrders: 0, refundedOrders: 0, refundedMinor: 0n, partiallyRefundedOrders: 0, netMinor: 0n,
  };
  for (const o of orders) {
    const status = o.status ?? "";
    if (!SALLA_STATUSES.has(status)) {
      throw new PlatformError(`Order ${o.id} has a status GLIO doesn't know ("${status}")`, "salla", "SALLA_UNKNOWN_STATUS", false);
    }
    if (SALLA_NOT_A_SALE.has(status)) {
      f.cancelledOrders += 1;
      continue;
    }
    if (o.total === null) throw new PlatformError(`Order ${o.id} has no total`, "salla", "SALLA_MISSING_TOTAL", false);
    if (!o.currency || o.currency !== currency) {
      throw new PlatformError(`Order ${o.id} is in ${o.currency ?? "no currency"}, the store reports in ${currency}`, "salla", "SALLA_MIXED_CURRENCY", false);
    }
    let total: bigint;
    try {
      total = decimalToMinor(o.total, currency);
    } catch (err) {
      if (!(err instanceof MoneyError)) throw err;
      throw new PlatformError(`Order ${o.id}: total "${o.total}" isn't a ${currency} amount`, "salla", "STORE_BAD_AMOUNT", false);
    }
    f.orders += 1;
    f.grossMinor += total;
    if (status === "restored") {
      f.refundedOrders += 1;
      f.refundedMinor += total;
    } else if (status === "restoring" || (o.refund_amount !== null && Number(o.refund_amount) > 0)) {
      f.partiallyRefundedOrders += 1;
    }
  }
  f.netMinor = f.grossMinor - f.refundedMinor;
  return f;
}

/**
 * An order total in minor units. Zid's raw `order_total` can carry calculation residue
 * (WAKE UP's first sync: "110.00009950243000" for 110.00; the docs show 124.1499994817 for 124.15).
 * Rule: an exact raw total is used as is. Otherwise Zid's own displayed total
 * (`order_total_string`, e.g. "110.00 SAR", what the merchant sees) is used, provided it parses
 * exactly in the currency and agrees with the raw value to within one minor unit. Without a usable
 * display, residue under a thousandth of a minor unit is read as the nearest amount. Anything else
 * is refused (STORE_BAD_AMOUNT): GLIO never picks a rounding itself.
 */
export function storeAmountToMinor(value: string, currency: string, orderId: string, displayed?: string | null): bigint {
  try {
    return decimalToMinor(value, currency);
  } catch (err) {
    if (!(err instanceof MoneyError)) throw err;
  }
  const digits = minorUnitDigits(currency);
  const raw = Number(value);
  const refuse = () => new PlatformError(`Order ${orderId}: total "${value}" (shown as "${displayed ?? ""}") isn't a ${currency} amount`,
    "zid", "STORE_BAD_AMOUNT", false);
  if (!Number.isFinite(raw) || raw < 0) throw refuse();
  const scaled = raw * 10 ** digits;
  if (displayed) {
    const text = displayed.replace(/[^\d.,]/g, "").replace(/,/g, "");
    let shown: bigint | null = null;
    try {
      shown = /^\d+(\.\d+)?$/.test(text) ? decimalToMinor(text, currency) : null;
    } catch {
      shown = null;
    }
    if (shown !== null && Math.abs(Number(shown) - scaled) <= 1) return shown;
    throw refuse();
  }
  const nearest = Math.round(scaled);
  if (Math.abs(scaled - nearest) < 0.001 && Number.isSafeInteger(nearest)) return BigInt(nearest);
  throw refuse();
}

/** True when Zid's formatted amount names the currency (code, or for SAR its Arabic forms and symbols). */
function mentionsCurrency(text: string | null, currency: string): boolean {
  if (!text) return false;
  if (text.toUpperCase().includes(currency)) return true;
  return currency === "SAR" && /ر\.?\s?س|﷼|\u20C1/.test(text);
}

export type StorePlatform = "zid" | "salla";
type StoreTokens = ZidTokens | SallaTokens;

/** The token bundle kept in the secret store (Vault) as JSON. Never in a table, never logged. */
export function packTokens(t: StoreTokens): string {
  return "managerToken" in t
    ? JSON.stringify({ authorization: t.authorization, managerToken: t.managerToken, refreshToken: t.refreshToken })
    : JSON.stringify({ accessToken: t.accessToken, refreshToken: t.refreshToken });
}
export function unpackTokens(value: string): ZidTokens {
  const t = JSON.parse(value) as Partial<ZidTokens>;
  if (!t.authorization || !t.managerToken || !t.refreshToken) throw new Error("Stored store tokens are incomplete");
  return { authorization: t.authorization, managerToken: t.managerToken, refreshToken: t.refreshToken, expiresIn: null };
}
function unpackSallaTokens(value: string): SallaTokens {
  const t = JSON.parse(value) as Partial<SallaTokens>;
  if (!t.accessToken || !t.refreshToken) throw new Error("Stored store tokens are incomplete");
  return { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresIn: null };
}
const expiryOf = (t: StoreTokens) => (t.expiresIn ? new Date(Date.now() + t.expiresIn * 1000).toISOString() : null);

/** Which Zid app issued a store's tokens (ADR-079): its keys refresh them. */
export type ZidApp = "private" | "market";

export type ConnectStoreArgs = {
  workspaceId: string;
  clientId: string;
  userId: string;
  /** From newSecretRef(platform). */
  secretRef: string;
} & ({ platform: "zid"; store: ZidStore; tokens: ZidTokens; zidApp: ZidApp } | { platform: "salla"; store: SallaStore; tokens: SallaTokens });

/**
 * Attach a store to a client. Same store again: reconnected (new tokens). A store already
 * attached to another client, or a client that already has a different store, is refused.
 */
export async function connectStore(
  deps: { db: SqlExecutor; secrets: SecretStore },
  args: ConnectStoreArgs,
): Promise<{ connectionId: string; reconnected: boolean }> {
  const out = await deps.db.transaction(async (q) => {
    const [client] = await q("select id from public.clients where workspace_id = $1 and id = $2 for update", [args.workspaceId, args.clientId]);
    if (!client) throw Object.assign(new Error("Client not found in this workspace"), { code: "CLIENT_NOT_FOUND" });
    const [sameStore] = await q(
      "select id, client_id from public.store_connections where workspace_id = $1 and platform = $2 and external_store_id = $3 for update",
      [args.workspaceId, args.platform, args.store.externalId],
    );
    if (sameStore && sameStore.client_id !== args.clientId) {
      throw Object.assign(new Error("This store is connected to another client"), { code: "STORE_CONNECTED_ELSEWHERE" });
    }
    // One store per client, whatever the platform (migration 0038).
    const [clientStore] = await q("select id, platform, external_store_id from public.store_connections where client_id = $1",
      [args.clientId]);
    if (clientStore && (clientStore.platform !== args.platform || clientStore.external_store_id !== args.store.externalId)) {
      throw Object.assign(new Error("This client already has a different store"), { code: "STORE_ALREADY_CONNECTED" });
    }
    await deps.secrets.put(args.secretRef, packTokens(args.tokens));
    let id = sameStore?.id as string | undefined;
    let oldRef: string | null = null;
    if (id) {
      await q(
        `update public.store_connections set name = coalesce($2, name), currency = coalesce($3, currency),
                timezone = coalesce($4, timezone), status = 'active', last_error_code = null
         where id = $1`,
        [id, args.store.name, args.store.currency, args.store.timezone],
      );
      const [old] = await q("select secret_ref from public.store_credentials where connection_id = $1", [id]);
      if (old && old.secret_ref !== args.secretRef) oldRef = old.secret_ref as string;
    } else {
      const [row] = await q(
        `insert into public.store_connections (workspace_id, client_id, platform, external_store_id, name, currency, timezone, connected_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
        [args.workspaceId, args.clientId, args.platform, args.store.externalId, args.store.name, args.store.currency, args.store.timezone, args.userId],
      );
      id = row!.id as string;
    }
    await q(
      `insert into public.store_credentials (connection_id, workspace_id, secret_ref, expires_at, refreshed_at, zid_app)
       values ($1, $2, $3, $4, now(), $5)
       on conflict (connection_id) do update set secret_ref = excluded.secret_ref, expires_at = excluded.expires_at, refreshed_at = now(),
                                                 zid_app = excluded.zid_app`,
      [id, args.workspaceId, args.secretRef, expiryOf(args.tokens), args.platform === "zid" ? args.zidApp : null],
    );
    await q(
      `insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, entity_type, entity_id, metadata)
       values ($1::uuid, 'user', $2::uuid, 'store.connected', 'store_connection', $3::text, $4)`,
      [args.workspaceId, args.userId, id, JSON.stringify({
        platform: args.platform, external_store_id: args.store.externalId, client_id: args.clientId, reconnected: Boolean(sameStore),
        ...(args.platform === "zid" ? { zid_app: args.zidApp } : {}),
      })],
    );
    return { id: id!, oldRef, reconnected: Boolean(sameStore) };
  });
  if (out.oldRef) await deps.secrets.delete?.(out.oldRef);
  return { connectionId: out.id, reconnected: out.reconnected };
}

/** Remove a store connection: its sales, payloads and credential row go by cascade; the tokens leave the secret store. */
export async function disconnectStore(
  deps: { db: SqlExecutor; secrets: SecretStore },
  args: { workspaceId: string; clientId: string; connectionId: string; userId: string },
): Promise<boolean> {
  const out = await deps.db.transaction(async (q) => {
    const [c] = await q(
      `select s.id, s.platform, s.external_store_id, s.name, c.secret_ref from public.store_connections s
       left join public.store_credentials c on c.connection_id = s.id
       where s.id = $1 and s.workspace_id = $2 and s.client_id = $3 for update of s`,
      [args.connectionId, args.workspaceId, args.clientId],
    );
    if (!c) return null;
    await q("delete from public.store_connections where id = $1", [args.connectionId]);
    await q(
      `insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, entity_type, entity_id, metadata)
       values ($1::uuid, 'user', $2::uuid, 'store.disconnected', 'store_connection', $3::text, $4)`,
      [args.workspaceId, args.userId, args.connectionId, JSON.stringify({
        platform: c.platform, external_store_id: c.external_store_id, name: c.name, client_id: args.clientId,
      })],
    );
    return (c.secret_ref as string | null) ?? null;
  });
  if (out === null) return false;
  if (out) await deps.secrets.delete?.(out).catch(() => {});
  return true;
}

interface ConnectionRow {
  id: string;
  workspace_id: string;
  client_id: string;
  platform: string;
  currency: string | null;
  timezone: string | null;
  secret_ref: string;
  refreshed_at: string;
  zid_app: ZidApp | null;
}

async function loadConnection(db: SqlExecutor, connectionId: string): Promise<ConnectionRow> {
  const [c] = await db.query(
    `select s.id, s.workspace_id, s.client_id, s.platform, s.currency, s.timezone, c.secret_ref, c.refreshed_at, c.zid_app
     from public.store_connections s join public.store_credentials c on c.connection_id = s.id where s.id = $1`,
    [connectionId],
  );
  if (!c) throw Object.assign(new Error("Store connection not found"), { code: "STORE_NOT_FOUND" });
  return c as ConnectionRow;
}

/** Codes that mean the store's sign-in is gone: the store is marked "needs reconnecting". */
const REAUTH_CODES = new Set(["ZID_UNAUTHORIZED", "ZID_TOKEN_FAILED", "SALLA_UNAUTHORIZED", "SALLA_TOKEN_FAILED"]);

/**
 * Codes that mean one store day's orders couldn't be read safely (ADR-074): that day is skipped and the
 * code recorded on the store, the other days still sync. Sign-in, network and response-format errors
 * are not here: they stop the sync.
 */
const DAY_REFUSAL_CODES = new Set([
  "ZID_MIXED_CURRENCY", "ZID_MISSING_TOTAL", "ZID_TOO_MANY_ORDERS",
  "SALLA_UNKNOWN_STATUS", "SALLA_BAD_DATE", "SALLA_MIXED_CURRENCY", "SALLA_MISSING_TOTAL", "SALLA_TOO_MANY_ORDERS",
  "STORE_BAD_AMOUNT",
]);

/** Name a failure: platform codes as they are; database errors by their SQLSTATE; amounts and others by kind. */
function errorCode(err: unknown): string {
  const raw = (err as { code?: unknown })?.code;
  return err instanceof PlatformError ? err.code
    : err instanceof MoneyError ? "STORE_BAD_AMOUNT"
    : typeof raw === "string" && /^[A-Z0-9_]{2,40}$/.test(raw) ? `STORE_DB_${raw}`
    : `STORE_SYNC_FAILED_${(err as Error)?.name ?? "UNKNOWN"}`.slice(0, 60);
}

function dayRefusalCode(err: unknown): string | null {
  if (!(err instanceof PlatformError) && !(err instanceof MoneyError)) return null;
  const code = errorCode(err);
  return DAY_REFUSAL_CODES.has(code) ? code : null;
}

async function markFailure(db: SqlExecutor, connectionId: string, err: unknown, opts: { reauth?: boolean } = {}): Promise<void> {
  const code = errorCode(err);
  const reauth = (opts.reauth ?? true) && REAUTH_CODES.has(code);
  await db.query(
    `update public.store_connections set last_error_code = $2, status = case when $3 then 'needs_reauth' else status end where id = $1`,
    [connectionId, code, reauth],
  );
}

export interface StoreSyncDeps {
  db: SqlExecutor;
  secrets: SecretStore;
  /** Zid's connector (Zid stores). */
  connector?: ZidConnector;
  /** Salla's connector (Salla stores). */
  salla?: SallaConnector;
  retry?: RetryOptions;
}

/** One store day from the store's platform: the request, the redacted orders as archived, and the figures. */
async function fetchStoreDay(deps: StoreSyncDeps, c: ConnectionRow, secret: string, day: string, tz: string) {
  if (c.platform === "salla") {
    if (!deps.salla) throw new Error("No Salla connector");
    const tokens = unpackSallaTokens(secret);
    const r = await withRetry(() => deps.salla!.ordersForDay(tokens, day, tz), deps.retry ?? defaultRetry);
    return {
      endpoint: SALLA_ORDERS_ENDPOINT, requestParams: r.requestParams, figures: aggregateSallaDay(r.orders, c.currency),
      payload: { day, time_zone: tz, pages: r.pages, total_reported: r.totalReported, outside_day: r.outsideDay, orders: r.orders },
    };
  }
  if (!deps.connector) throw new Error("No Zid connector");
  const tokens = unpackTokens(secret);
  const r = await withRetry(() => deps.connector!.ordersForDay(tokens, day, utcOffsetFor(tz, day)), deps.retry ?? defaultRetry);
  return {
    endpoint: ZID_ORDERS_ENDPOINT, requestParams: r.requestParams, figures: aggregateStoreDay(r.orders, c.currency),
    payload: { day, time_zone: tz, pages: r.pages, total_reported: r.totalReported, orders: r.orders },
  };
}

/**
 * Fetch and store store days in [dateFrom, dateTo]. Each day: one order-list request per 100
 * orders, redacted, archived (deduplicated by content), and its figures upserted.
 *
 * Order: days with no figures yet first, then the others; newest first within each group, so the
 * recent days are filled before older ones. With `deadlineAt` (epoch ms) it stops cleanly before
 * starting a day after the deadline (a busy store needs ~1 request per 100 orders per day, and Zid
 * allows 60 a minute) and reports `complete: false`; calling again continues with what is missing.
 */
export async function syncStoreSales(
  deps: StoreSyncDeps,
  args: {
    connectionId: string; dateFrom: string; dateTo: string; deadlineAt?: number; now?: () => number;
    /**
     * Also fetch today so far (the store's time zone), first: archived as its own raw response (marked
     * `partial`, with the time it was checked) and never written to store_sales_daily, which holds finished
     * days only. The store card shows it as "Today so far" (STORE_TODAY_KIND).
     */
    today?: boolean;
    /** Only today (with `today`): no finished day is fetched. A Zid order event about today uses this. */
    todayOnly?: boolean;
    /** What started the check, kept with it (e.g. "zid:order.create"); the store card says it came from Zid. */
    trigger?: string;
  },
): Promise<{ days: number; orders: number; complete: boolean; remaining: number; todayOrders: number | null }> {
  if (args.dateTo < args.dateFrom) throw new Error("dateTo is before dateFrom");
  const c = await loadConnection(deps.db, args.connectionId);
  const secret = await deps.secrets.get(c.secret_ref);
  const tz = c.timezone ?? STORE_DEFAULT_TIMEZONE;
  const now = args.now ?? Date.now;
  const all: string[] = [];
  for (let day = args.dateTo; day >= args.dateFrom; day = addDays(day, -1)) {
    all.push(day);
    if (all.length > STORE_MAX_DAYS) throw new Error(`At most ${STORE_MAX_DAYS} days per store sync`);
  }
  const have = new Set((await deps.db.query(
    "select date::text as d from public.store_sales_daily where connection_id = $1 and date between $2 and $3",
    [c.id, args.dateFrom, args.dateTo],
  )).map((r) => r.d as string));
  const queue = args.todayOnly ? [] : [...all.filter((d) => !have.has(d)), ...all.filter((d) => have.has(d))];
  let days = 0;
  let orders = 0;
  /** The first day refused for its data (ADR-074): recorded on the store, the other days still synced. */
  let refused: string | null = null;
  let todayOrders: number | null = null;
  try {
    if (args.today) {
      const today = todayIn(tz, new Date(now()));
      try {
        const result = await fetchStoreDay(deps, c, secret, today, tz);
        if (result.figures) {
          todayOrders = result.figures.orders;
          // A new row per check (the check time is part of it), so the newest row is always the latest state.
          const payload = { ...result.payload, kind: STORE_TODAY_KIND, partial: true, checked_at: new Date(now()).toISOString(),
            ...(args.trigger ? { trigger: args.trigger.slice(0, 60) } : {}) };
          await deps.db.query(
            `insert into public.store_payloads (workspace_id, client_id, connection_id, platform, endpoint, request_params, payload, payload_sha256)
             values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (connection_id, endpoint, payload_sha256) do nothing`,
            [c.workspace_id, c.client_id, c.id, c.platform, result.endpoint, JSON.stringify(result.requestParams), JSON.stringify(payload), sha256OfJson(payload)],
          );
        }
      } catch (err) {
        const code = dayRefusalCode(err);
        if (!code) throw err;
        console.error(JSON.stringify({ event: "store_day_refused", connection: c.id, day: today, code, error: (err as Error).message.slice(0, 300) }));
        refused ??= code;
      }
    }
    for (const day of queue) {
      if (args.deadlineAt !== undefined && now() >= args.deadlineAt) break;
      days++;
      let result;
      try {
        result = await fetchStoreDay(deps, c, secret, day, tz);
      } catch (err) {
        const code = dayRefusalCode(err);
        if (!code) throw err;
        // A day GLIO can't read safely keeps no new figures, but must not block every other day: being
        // "missing", it would come first in every later sync and stop it there.
        console.error(JSON.stringify({ event: "store_day_refused", connection: c.id, day, code, error: (err as Error).message.slice(0, 300) }));
        refused ??= code;
        continue;
      }
      const figures = result.figures;
      if (!figures) continue;
      orders += figures.orders;
      const payload = result.payload;
      const sha = sha256OfJson(payload);
      await deps.db.transaction(async (q) => {
        let [p] = await q(
          `insert into public.store_payloads (workspace_id, client_id, connection_id, platform, endpoint, request_params, payload, payload_sha256)
           values ($1, $2, $3, $4, $5, $6, $7, $8)
           on conflict (connection_id, endpoint, payload_sha256) do nothing returning id`,
          [c.workspace_id, c.client_id, c.id, c.platform, result.endpoint, JSON.stringify(result.requestParams), JSON.stringify(payload), sha],
        );
        if (!p) [p] = await q("select id from public.store_payloads where connection_id = $1 and endpoint = $2 and payload_sha256 = $3",
          [c.id, result.endpoint, sha]);
        await q(
          `insert into public.store_sales_daily (workspace_id, client_id, connection_id, platform, date, currency, orders, gross_sales_minor,
                                                 cancelled_orders, refunded_orders, refunded_minor, partially_refunded_orders, net_sales_minor, raw_payload_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           on conflict (connection_id, date) do update set
             currency = excluded.currency, orders = excluded.orders, gross_sales_minor = excluded.gross_sales_minor,
             cancelled_orders = excluded.cancelled_orders, refunded_orders = excluded.refunded_orders,
             refunded_minor = excluded.refunded_minor, partially_refunded_orders = excluded.partially_refunded_orders,
             net_sales_minor = excluded.net_sales_minor, raw_payload_id = excluded.raw_payload_id, updated_at = now()
           where store_sales_daily.raw_payload_id is distinct from excluded.raw_payload_id`,
          [c.workspace_id, c.client_id, c.id, c.platform, day, figures.currency, figures.orders, String(figures.grossMinor),
            figures.cancelledOrders, figures.refundedOrders, String(figures.refundedMinor), figures.partiallyRefundedOrders,
            String(figures.netMinor), p!.id],
        );
      });
    }
  } catch (err) {
    // Refused sign-in, but the stored tokens changed since this sync read them (a refresh ran meanwhile and
    // Salla retired the old access token): the store is fine, so it is not marked for reconnecting.
    const rotated = REAUTH_CODES.has(errorCode(err)) && await deps.secrets.get(c.secret_ref).then((v) => v !== secret, () => false);
    await markFailure(deps.db, c.id, err, { reauth: !rotated });
    throw err;
  }
  await deps.db.query(
    "update public.store_connections set last_synced_at = now(), last_error_code = $2, status = 'active' where id = $1",
    [c.id, refused],
  );
  return { days, orders, complete: days === queue.length, remaining: queue.length - days, todayOrders };
}

/**
 * Refresh a store's tokens when the last refresh is older than `afterDays` (Zid's refresh
 * token lives 1 year; a refresh replaces the whole set, so the new set is stored at once).
 */
export async function refreshStoreTokensIfDue(
  /** `app`: the Zid app that issued the tokens (ADR-079); its keys must be used. Missing = the private app (older rows). */
  deps: { db: SqlExecutor; secrets: SecretStore; refresh: (refreshToken: string, app: ZidApp) => Promise<ZidTokens> },
  args: { connectionId: string; afterDays?: number; now?: Date },
): Promise<"refreshed" | "not_due"> {
  const c = await loadConnection(deps.db, args.connectionId);
  const now = args.now ?? new Date();
  const ageDays = (now.getTime() - new Date(c.refreshed_at).getTime()) / 86_400_000;
  if (ageDays < (args.afterDays ?? STORE_REFRESH_AFTER_DAYS)) return "not_due";
  try {
    const current = unpackTokens(await deps.secrets.get(c.secret_ref));
    const next = await deps.refresh(current.refreshToken, c.zid_app ?? "private");
    await deps.secrets.put(c.secret_ref, packTokens(next));
    await deps.db.query("update public.store_credentials set refreshed_at = now(), expires_at = coalesce($2, expires_at) where connection_id = $1",
      [c.id, expiryOf(next)]);
    return "refreshed";
  } catch (err) {
    await markFailure(deps.db, c.id, err);
    throw err;
  }
}

/**
 * Refresh a Salla store's tokens when due (ADR-073): the last refresh is over 7 days old, or the access
 * token has under 5 days left. Salla's refresh token is SINGLE USE (reusing one revokes every token and
 * the merchant must reinstall), so the credential row is locked for the whole refresh: a second caller
 * waits, then sees it is no longer due. The new set is stored before the lock is released. A refused
 * refresh marks the store "needs reconnecting".
 */
export async function refreshSallaTokensIfDue(
  deps: { db: SqlExecutor; secrets: SecretStore; refresh: (refreshToken: string) => Promise<SallaTokens> },
  args: { connectionId: string; now?: Date },
): Promise<"refreshed" | "not_due"> {
  const now = args.now ?? new Date();
  try {
    return await deps.db.transaction(async (q) => {
      const [c] = await q(
        `select c.secret_ref, c.refreshed_at, c.expires_at, s.platform from public.store_credentials c
         join public.store_connections s on s.id = c.connection_id where c.connection_id = $1 for update of c`,
        [args.connectionId],
      );
      if (!c) throw Object.assign(new Error("Store connection not found"), { code: "STORE_NOT_FOUND" });
      if (c.platform !== "salla") throw new Error("Not a Salla store");
      const ageDays = (now.getTime() - new Date(c.refreshed_at).getTime()) / 86_400_000;
      const leftDays = c.expires_at ? (new Date(c.expires_at).getTime() - now.getTime()) / 86_400_000 : null;
      if (ageDays < SALLA_REFRESH_AFTER_DAYS && (leftDays === null || leftDays >= SALLA_REFRESH_BEFORE_EXPIRY_DAYS)) return "not_due";
      const current = unpackSallaTokens(await deps.secrets.get(c.secret_ref));
      const next = await deps.refresh(current.refreshToken);
      // The old refresh token is dead now: store the new set at once, retrying a failed write.
      let stored = false;
      for (let attempt = 0; attempt < 3 && !stored; attempt++) {
        try {
          await deps.secrets.put(c.secret_ref, packTokens(next));
          stored = true;
        } catch (err) {
          if (attempt === 2) {
            console.error(JSON.stringify({ event: "salla_token_store_failed", connection: args.connectionId, error: (err as Error)?.name }));
            throw new PlatformError("New Salla tokens could not be stored (reconnect needed)", "salla", "SALLA_TOKEN_FAILED", false);
          }
        }
      }
      await q("update public.store_credentials set refreshed_at = $2, expires_at = $3 where connection_id = $1",
        [args.connectionId, now.toISOString(), next.expiresIn ? new Date(now.getTime() + next.expiresIn * 1000).toISOString() : null]);
      return "refreshed" as const;
    });
  } catch (err) {
    await markFailure(deps.db, args.connectionId, err);
    throw err;
  }
}
