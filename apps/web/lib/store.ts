import { type RedactedOrder, SallaConnector, type SallaRedactedOrder, ZidConnector } from "@glio/connectors";
import { addDays, todayIn } from "@glio/core";
import {
  STORE_DEFAULT_TIMEZONE, STORE_MAX_DAYS, STORE_TODAY_KIND, type SqlExecutor, type StorePlatform, VaultSecretStore, type ZidApp,
  aggregateSallaDay, aggregateStoreDay, refreshSallaTokensIfDue, refreshStoreTokensIfDue, subscribeZidOrderEvents, syncStoreSales,
} from "@glio/sync";
import type { Period } from "./delta";
import { env } from "./env";

/**
 * SERVER ONLY. Store sales (Zid, ADR-039; Salla, ADR-073): sync, and the client page's store view.
 * Callers check permissions first (clientAccess) — these run as the server.
 */

export interface StoreConnection {
  id: string;
  platform: StorePlatform;
  name: string | null;
  externalStoreId: string;
  currency: string | null;
  status: "active" | "needs_reauth";
  lastErrorCode: string | null;
  lastSyncedAt: string | null;
}

export type TrackingVerdict = "double_counting" | "pixel_missing" | "consistent" | "not_enough_data";

export interface StoreView {
  connection: StoreConnection;
  /** Days in the period that have store figures. */
  daysWithData: number;
  periodDays: number;
  currency: string | null;
  orders: number;
  grossMinor: bigint;
  refundedMinor: bigint;
  netMinor: bigint;
  cancelledOrders: number;
  partiallyRefundedOrders: number;
  /**
   * ALL channels' ad spend on the days that have store figures, in the store's currency (overall ROAS divides by it,
   * like the report, ADR-053/055). Null when any channel uses another currency or a day's spend isn't known.
   */
  adSpendMinor: bigint | null;
  /** TikTok spend and TikTok-reported WEBSITE purchase value on the same days (the tracking check: TikTok's pixel). */
  tiktokSpendMinor: bigint | null;
  tiktokWebValueMinor: bigint | null;
  tracking: TrackingVerdict;
  /**
   * Today so far (the store's time zone), from the newest archived today check (null when the last sync didn't
   * check today, or GLIO can't read the list safely). Provisional: never in the period figures or a report.
   */
  today: StoreToday | null;
}

export interface StoreToday {
  day: string;
  checkedAt: string;
  currency: string;
  orders: number;
  netMinor: bigint;
  cancelledOrders: number;
  /** The Zid order event that started this check (e.g. "order.create"), or null for a sync a person started. */
  zidEvent: string | null;
}

export interface StoreSyncOutcome {
  /** 0 = no store connected (or its platform's app keys not configured). */
  stores: number;
  /** False when the time budget ran out first; the next sync continues with the missing days. */
  complete: boolean;
  days: number;
  remaining: number;
}

/** Whether GLIO has the app keys for a store platform (Vercel env). */
/** The keys of the Zid app that issued a store's tokens (ADR-079): the private app (WAKE UP) or the App Market app. */
export function zidKeys(app: ZidApp): { clientId: string; clientSecret: string } {
  return app === "market"
    ? { clientId: env.zidMarketClientId(), clientSecret: env.zidMarketClientSecret() }
    : { clientId: env.zidClientId(), clientSecret: env.zidClientSecret() };
}

/** New connections use the App Market app once its keys are set (any store can install it); until then the private app. */
export function zidAppForNewConnections(): ZidApp | null {
  return env.zidMarketConfigured() ? "market" : env.zidConfigured() ? "private" : null;
}

export function storePlatformConfigured(platform: string): boolean {
  return platform === "salla" ? env.sallaConfigured() : platform === "zid" ? env.zidConfigured() || env.zidMarketConfigured() : false;
}

/**
 * Sync (and, when due, refresh the tokens of) the client's store (Zid or Salla) for a period, within a
 * time budget: missing days first, newest first (a busy store needs ~1 request per 100 Zid orders or
 * 30 Salla orders per day), so repeated syncs fill the period in.
 */
export async function syncClientStore(
  db: SqlExecutor, ws: string, client: string, from: string, to: string, budgetMs = 20_000,
  /**
   * today: also fetch today so far (on for every sync a person starts; the nightly job leaves it out).
   * todayOnly / trigger: a Zid order event about today (ADR-081). Every sync a person starts also
   * (re)subscribes an App Market store to Zid's order events.
   */
  opts: { today?: boolean; todayOnly?: boolean; trigger?: string } = {},
): Promise<StoreSyncOutcome> {
  const deadlineAt = Date.now() + budgetMs;
  const [c] = await db.query(
    "select id, platform from public.store_connections where workspace_id = $1 and client_id = $2",
    [ws, client],
  );
  if (!c || !storePlatformConfigured(c.platform)) return { stores: 0, complete: true, days: 0, remaining: 0 };
  const secrets = new VaultSecretStore(db);
  let connectors: { connector?: ZidConnector; salla?: SallaConnector };
  if (c.platform === "salla") {
    const salla = new SallaConnector();
    await refreshSallaTokensIfDue({
      db, secrets,
      refresh: (refreshToken) => salla.refresh({ clientId: env.sallaClientId(), clientSecret: env.sallaClientSecret(), refreshToken }),
    }, { connectionId: c.id });
    connectors = { salla };
  } else {
    const connector = new ZidConnector();
    await refreshStoreTokensIfDue({
      db, secrets,
      refresh: (refreshToken, app) => connector.refresh({ ...zidKeys(app), redirectUri: env.zidRedirectUri(), refreshToken }),
    }, { connectionId: c.id });
    connectors = { connector };
  }
  const earliest = addDays(to, -(STORE_MAX_DAYS - 1));
  const r = await syncStoreSales(
    // Short retries: a long back-off would eat the time budget; the next sync picks up what's left.
    { db, secrets, ...connectors, retry: { attempts: 3, baseDelayMs: 1_000, maxDelayMs: 4_000, sleep: (ms) => new Promise((res) => setTimeout(res, ms)) } },
    { connectionId: c.id, dateFrom: from < earliest ? earliest : from, dateTo: to, deadlineAt, today: opts.today ?? true,
      todayOnly: opts.todayOnly, trigger: opts.trigger },
  );
  if (c.platform === "zid" && (opts.today ?? true) && !opts.trigger && connectors.connector) {
    await subscribeOrderEvents(db, secrets, connectors.connector, c.id as string);
  }
  return { stores: 1, complete: r.complete, days: r.days, remaining: r.remaining };
}

/**
 * After a reinstall (the store's connections got new tokens without a sync): subscribe every App Market
 * connection of that store to Zid's order events again, since Zid deleted them on uninstall. Never throws.
 */
export async function resubscribeZidStore(db: SqlExecutor, storeId: string): Promise<void> {
  const rows = await db.query(
    `select s.id from public.store_connections s join public.store_credentials c on c.connection_id = s.id
     where s.platform = 'zid' and s.external_store_id = $1 and c.zid_app = 'market'`,
    [storeId],
  ).catch(() => [] as Array<Record<string, unknown>>);
  const connector = new ZidConnector();
  for (const r of rows) await subscribeOrderEvents(db, new VaultSecretStore(db), connector, r.id as string);
}

/** Subscribe an App Market store to Zid's order events (ADR-081). Never fails the sync: logged instead. */
async function subscribeOrderEvents(db: SqlExecutor, secrets: VaultSecretStore, connector: ZidConnector, connectionId: string): Promise<void> {
  try {
    const n = await subscribeZidOrderEvents({ db, secrets, connector }, { connectionId, targetBase: env.appUrl(), secret: env.zidWebhookSecret() });
    if (n > 0) console.info(JSON.stringify({ event: "zid_order_webhooks", connection: connectionId, events: n }));
  } catch (err) {
    const code = (err as { code?: string }).code ?? "UNKNOWN";
    console.error(JSON.stringify({ event: "zid_order_webhooks_failed", connection: connectionId, code, error: String((err as Error).message ?? err).slice(0, 300) }));
  }
}

/**
 * The tracking check: how TikTok's reported website purchase value compares with what the
 * store actually sold over the same days. TikTok only counts sales it attributes to its ads,
 * so LESS than the store is normal. MORE than the store usually means the purchase event fires
 * twice (or for non-purchases); almost nothing while the store sells and ads run suggests the
 * pixel or its purchase event is not set up.
 */
export function trackingVerdict(a: { storeGrossMinor: bigint; storeOrders: number; tiktokWebValueMinor: bigint | null; tiktokSpendMinor: bigint | null }): TrackingVerdict {
  if (a.tiktokWebValueMinor === null || a.tiktokSpendMinor === null || a.tiktokSpendMinor === 0n || a.storeOrders < 5) return "not_enough_data";
  // More than the whole store sold (5% tolerance for timing: TikTok attributes by click/view time).
  if (a.tiktokWebValueMinor * 100n > a.storeGrossMinor * 105n) return "double_counting";
  // Under 1% of store sales while ads spend and the store had at least 20 orders.
  if (a.storeOrders >= 20 && a.tiktokWebValueMinor * 100n < a.storeGrossMinor) return "pixel_missing";
  return "consistent";
}

export async function loadStoreView(db: SqlExecutor, clientId: string, period: Period): Promise<StoreView | null> {
  const [c] = await db.query(
    `select id, platform, name, external_store_id, currency, timezone, status, last_error_code, last_synced_at
     from public.store_connections where client_id = $1`,
    [clientId],
  );
  if (!c) return null;
  const today = await loadStoreToday(db, c as { id: string; platform: string; currency: string | null; timezone: string | null });
  const [s] = await db.query(
    `select count(*)::int as days, count(distinct currency)::int as currencies, min(currency) as currency,
            coalesce(sum(orders), 0)::int as orders, coalesce(sum(gross_sales_minor), 0)::text as gross,
            coalesce(sum(refunded_minor), 0)::text as refunded, coalesce(sum(net_sales_minor), 0)::text as net,
            coalesce(sum(cancelled_orders), 0)::int as cancelled, coalesce(sum(partially_refunded_orders), 0)::int as partial
     from public.store_sales_daily where connection_id = $1 and date between $2 and $3`,
    [c.id, period.from, period.to],
  );
  const currency = s!.currencies === 1 ? (s!.currency as string) : null;
  // TikTok on exactly the days that have store figures (so a half-synced period can't skew ROAS),
  // in the same currency only (no conversion, ever).
  const [t] = await db.query(
    `select count(distinct m.currency)::int as currencies, min(m.currency) as currency,
            sum(m.spend_minor)::text as spend, sum(m.purchase_value_minor)::text as web_value,
            count(*)::int as n, count(m.purchase_value_minor)::int as n_value
     from public.metric_daily m
     where m.client_id = $1 and m.platform = 'tiktok' and m.level = 'campaign' and m.date between $2 and $3
       and exists (select 1 from public.store_sales_daily s where s.connection_id = $4 and s.date = m.date)`,
    [clientId, period.from, period.to, c.id],
  );
  const sameCurrency = t!.n > 0 && t!.currencies === 1 && currency !== null && t!.currency === currency;
  const tiktokSpendMinor = sameCurrency && t!.spend !== null ? BigInt(t!.spend) : null;
  // Every channel (TikTok, Snapchat, Meta, Google Ads) on the same days, for overall ROAS.
  const [a] = await db.query(
    `select count(distinct m.currency)::int as currencies, min(m.currency) as currency, sum(m.spend_minor)::text as spend,
            count(*)::int as n, count(m.spend_minor)::int as n_spend
     from public.metric_daily m
     where m.client_id = $1 and m.level = 'campaign' and m.date between $2 and $3
       and exists (select 1 from public.store_sales_daily s where s.connection_id = $4 and s.date = m.date)`,
    [clientId, period.from, period.to, c.id],
  );
  const adSpendMinor = a!.n > 0 && a!.currencies === 1 && a!.currency === currency && a!.n_spend === a!.n ? BigInt(a!.spend) : null;
  const tiktokWebValueMinor = sameCurrency && t!.n_value === t!.n && t!.web_value !== null ? BigInt(t!.web_value) : null;
  const grossMinor = BigInt(s!.gross);
  const periodDays = Math.round((Date.parse(`${period.to}T00:00:00Z`) - Date.parse(`${period.from}T00:00:00Z`)) / 86_400_000) + 1;
  return {
    connection: {
      id: c.id, platform: c.platform, name: c.name, externalStoreId: c.external_store_id, currency: c.currency, status: c.status,
      lastErrorCode: c.last_error_code, lastSyncedAt: c.last_synced_at ? new Date(c.last_synced_at).toISOString() : null,
    },
    daysWithData: s!.days, periodDays, currency,
    orders: s!.orders, grossMinor, refundedMinor: BigInt(s!.refunded), netMinor: BigInt(s!.net),
    cancelledOrders: s!.cancelled, partiallyRefundedOrders: s!.partial,
    adSpendMinor, tiktokSpendMinor, tiktokWebValueMinor,
    tracking: trackingVerdict({ storeGrossMinor: grossMinor, storeOrders: s!.orders, tiktokWebValueMinor, tiktokSpendMinor }),
    today,
  };
}

/** The newest today-so-far check, recomputed from its archived order list (the same rules as a finished day). */
async function loadStoreToday(
  db: SqlExecutor, c: { id: string; platform: string; currency: string | null; timezone: string | null },
): Promise<StoreToday | null> {
  const day = todayIn(c.timezone ?? STORE_DEFAULT_TIMEZONE);
  const [p] = await db.query(
    `select payload from public.store_payloads
     where connection_id = $1 and payload->>'kind' = $2 and payload->>'day' = $3
     order by id desc limit 1`,
    [c.id, STORE_TODAY_KIND, day],
  );
  if (!p) return null;
  const payload = p.payload as { orders?: unknown[]; checked_at?: string; trigger?: string };
  if (!Array.isArray(payload.orders) || typeof payload.checked_at !== "string") return null;
  try {
    const f = c.platform === "salla"
      ? aggregateSallaDay(payload.orders as SallaRedactedOrder[], c.currency)
      : aggregateStoreDay(payload.orders as RedactedOrder[], c.currency);
    const zidEvent = typeof payload.trigger === "string" && payload.trigger.startsWith("zid:") ? payload.trigger.slice(4) : null;
    return f ? {
      day, checkedAt: payload.checked_at, currency: f.currency, orders: f.orders, netMinor: f.netMinor, cancelledOrders: f.cancelledOrders, zidEvent,
    } : null;
  } catch {
    return null; // a list GLIO can't read safely shows nothing rather than a guess
  }
}
