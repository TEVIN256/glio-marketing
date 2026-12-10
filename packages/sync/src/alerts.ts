import { DEMO_EXTERNAL_ID } from "@glio/connectors";
import { addDays, minorUnitDigits, todayIn } from "@glio/core";
import type { SqlExecutor } from "./sql.ts";

/**
 * Daily alerts (ADR-063): after the morning refresh, look at every connected ad account for the day that just
 * ended (Riyadh) and record what needs attention. Rules only read stored rows; amounts stay exact minor units.
 *
 *  - sync_failing      the account's latest data refresh (not "today so far") failed.
 *  - delivery_stopped  it spent on at least 5 of the 7 days before, and nothing on the day.
 *  - spend_spike       it spent on at least 5 of the 7 days before, and on the day at least twice its daily
 *                      average over those 7 days, and at least 100 in its currency.
 *
 * The spend rules need GLIO's data for those 8 days to be complete (a succeeded refresh covering them, every
 * row's spend known); otherwise they say nothing rather than guess. One row per account, kind and day. An alert
 * that was already raised the day before is "continuing": recorded (with the day it started), not emailed again.
 *
 *  - below_break_even  (ADR-065) the client has a gross margin, and over the 3 days ending on the day the account
 *                      spent at least BREAK_EVEN_MIN_SPEND_MAJOR and its ROAS (purchase value from the client's
 *                      chosen sources, as in reports / spend) was below break-even (100 / margin%), on each day
 *                      and in total. Exact integer comparison; needs every day's spend and value known.
 *
 * Per client (ADR-067, `client_alert_settings`): any kind can be switched off, and the spike multiple and minimum,
 * the break-even days (2-7) and minimum spend, and the orders minimum can be changed; the constants are the defaults.
 *
 * Stores (ADR-064), checked by detectStoreAlerts after the store job:
 *  - store_sync_failing  the store's sales haven't refreshed: last attempt failed, sign-in lost, or nothing
 *                        successful for over STORE_STALE_HOURS.
 *  - orders_stopped      orders on every one of the 7 days before (at least MIN_PRIOR_ORDERS in all), and none
 *                        on the day. Needs a stored row for all 8 days (a day with no orders has a row with 0).
 *  - orders_dropped      (ADR-068) orders on every one of the 7 days before (at least DROP_MIN_PRIOR_ORDERS in all),
 *                        and on the day some, but at most DROP_MAX_PCT% of the daily average over those 7 days.
 *  - store_below_break_even  (ADR-066) the client has a gross margin, and over the 3 days ending on the day overall
 *                        ROAS (store net sales / ad spend on all channels, as on the client page, ADR-055) was below
 *                        break-even on each day and in total, with at least BREAK_EVEN_MIN_SPEND_MAJOR spent. Needs
 *                        the store's rows for the 3 days, and every ad row's spend known, in the store's currency.
 */

export type AdAlertKind = "sync_failing" | "delivery_stopped" | "spend_spike" | "below_break_even";
export type StoreAlertKind = "store_sync_failing" | "orders_stopped" | "orders_dropped" | "store_below_break_even";
export type AlertKind = AdAlertKind | StoreAlertKind;

export interface AlertDetails {
  /** sync_failing */
  error_code?: string | null;
  last_succeeded_at?: string | null;
  /** spend rules: the account's currency and exact minor-unit amounts */
  currency?: string;
  spend_minor?: string;
  prior_total_minor?: string;
  prior_days?: number;
  spent_days?: number;
  /** below_break_even: purchase value over the days (minor units), the client's gross margin ("40.00");
   *  store_below_break_even: value_minor is the store's net sales and spend_minor the ad spend on all channels */
  value_minor?: string;
  gross_margin_pct?: string;
  days?: number;
  /** store_sync_failing: when the store's sales last refreshed; whether the store platform's sign-in (Zid, Salla) was lost */
  last_synced_at?: string | null;
  needs_reauth?: boolean;
  /** orders_stopped: orders on the 7 days before and on the day; orders cancelled on the day */
  prior_orders?: number;
  orders?: number;
  cancelled_orders?: number;
  /** set when the same alert was raised the day before: the first day of the streak */
  since?: string;
}

export interface NewAlert {
  id: string;
  workspace_id: string;
  client_id: string;
  ad_account_id: string | null;
  store_connection_id: string | null;
  kind: AlertKind;
  date: string;
  details: AlertDetails;
}

/** An alert raised within this many days before is "continuing" (not emailed again). */
export const CONTINUING_LOOKBACK_DAYS = 3;
/** Days before an alert row is deleted. */
export const ALERT_RETENTION_DAYS = 90;
/** Minimum days with spend in the 7 before, for the spend rules to have a usual level to compare with. */
export const MIN_SPENT_DAYS = 5;
/** A spike is at least this many times the daily average of the 7 days before (default; per client, ADR-067). */
export const SPIKE_FACTOR = 2n;
/** ...and at least this much in the account's currency (major units). */
export const SPIKE_MIN_MAJOR = 100n;
/** below_break_even looks at this many days, ending on the day... */
export const BREAK_EVEN_DAYS = 3;
/** ...in which the account spent at least this much in its currency (major units). */
export const BREAK_EVEN_MIN_SPEND_MAJOR = 300n;
/** A store whose sales last refreshed longer ago than this is "not refreshing" (the job runs every morning). */
export const STORE_STALE_HOURS = 36;
/** orders_stopped needs at least this many orders over the 7 days before (5 a day on average)... */
export const MIN_PRIOR_ORDERS = 35;

/** orders_dropped: the day had at most this % of the 7-day daily average (but some orders)... */
export const DROP_MAX_PCT = 25;
/** ...after at least this many orders over the 7 days (10 a day on average; fewer is too noisy to judge a drop). */
export const DROP_MIN_PRIOR_ORDERS = 70;

/** A client's alert settings (ADR-067, `client_alert_settings`; no row = these defaults). */
export interface AlertSettings {
  disabledKinds: AlertKind[];
  spikeFactorPct: number;
  spikeMinMajor: number;
  breakEvenDays: number;
  breakEvenMinSpendMajor: number;
  ordersMinPrior: number;
}
export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  disabledKinds: [],
  spikeFactorPct: Number(SPIKE_FACTOR) * 100,
  spikeMinMajor: Number(SPIKE_MIN_MAJOR),
  breakEvenDays: BREAK_EVEN_DAYS,
  breakEvenMinSpendMajor: Number(BREAK_EVEN_MIN_SPEND_MAJOR),
  ordersMinPrior: MIN_PRIOR_ORDERS,
};

/** Settings for these clients; clients without a row get the defaults. */
export async function loadAlertSettings(db: SqlExecutor, clientIds: string[]): Promise<Map<string, AlertSettings>> {
  const out = new Map<string, AlertSettings>(clientIds.map((id) => [id, DEFAULT_ALERT_SETTINGS]));
  if (clientIds.length === 0) return out;
  const rows = await db.query(
    `select client_id, disabled_kinds, spike_factor_pct, spike_min_major, break_even_days, break_even_min_spend_major, orders_min_prior
     from public.client_alert_settings where client_id = any($1::uuid[])`,
    [clientIds],
  );
  for (const r of rows) {
    out.set(r.client_id, {
      disabledKinds: (r.disabled_kinds ?? []) as AlertKind[],
      spikeFactorPct: r.spike_factor_pct, spikeMinMajor: r.spike_min_major, breakEvenDays: r.break_even_days,
      breakEvenMinSpendMajor: r.break_even_min_spend_major, ordersMinPrior: r.orders_min_prior,
    });
  }
  return out;
}

/** Who an alert is about: an ad account or a store. */
interface Target { workspace_id: string; client_id: string; ad_account_id: string | null; store_connection_id: string | null }
interface Candidate { target: Target; kind: AlertKind; details: AlertDetails }
interface Account { id: string; workspace_id: string; client_id: string; currency: string | null; platform: string; timezone: string | null }

/** Whether `day` has ended in the account's time zone (platforms date their figures in it). Unknown zone = Riyadh. */
function dayEndedIn(timeZone: string | null, day: string, now: Date): boolean {
  try {
    return todayIn(timeZone ?? "Asia/Riyadh", now) > day;
  } catch {
    return todayIn("Asia/Riyadh", now) > day; // not a valid IANA zone
  }
}

/** What the rules decide for one account's 8 days of spend (the 7 before `day`, then `day`). Pure; exported for tests. */
export function spendRules(
  prior: Array<bigint | null>, dayMinor: bigint | null, currency: string,
  opts: Pick<AlertSettings, "spikeFactorPct" | "spikeMinMajor"> = DEFAULT_ALERT_SETTINGS,
): Array<{ kind: "delivery_stopped" | "spend_spike"; details: AlertDetails }> {
  if (prior.length !== 7 || prior.some((v) => v === null) || dayMinor === null) return [];
  const known = prior as bigint[];
  const total = known.reduce((a, b) => a + b, 0n);
  const spentDays = known.filter((v) => v > 0n).length;
  if (spentDays < MIN_SPENT_DAYS) return [];
  const details: AlertDetails = {
    currency, spend_minor: String(dayMinor), prior_total_minor: String(total), prior_days: 7, spent_days: spentDays,
  };
  if (dayMinor === 0n) return [{ kind: "delivery_stopped", details }];
  const minimum = BigInt(opts.spikeMinMajor) * 10n ** BigInt(minorUnitDigits(currency));
  // day >= f% x (total / 7)  <=>  day x 7 x 100 >= f x total (exact, no rounding)
  if (dayMinor * 700n >= BigInt(opts.spikeFactorPct) * total && dayMinor >= minimum) return [{ kind: "spend_spike", details }];
  return [];
}

/** "40.00" -> 4000 (hundredths of a percent), exactly; null when not a margin in (0, 100]. */
export function marginBasisPoints(text: string | null | undefined): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text ?? "");
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bp > 0 && bp <= 10_000 ? bp : null;
}

/**
 * below_break_even for one account's last few days (oldest first, 2 to 7; null = not known). Pure; exported for
 * tests. ROAS < 100/m  <=>  value x marginBp < spend x 10000 (exact).
 */
export function breakEvenRule(
  days: Array<{ spend: bigint | null; value: bigint | null }>, marginBp: number, currency: string, margin: string,
  minSpendMajor: number = Number(BREAK_EVEN_MIN_SPEND_MAJOR),
): Array<{ kind: "below_break_even"; details: AlertDetails }> {
  if (days.length < 2 || days.length > 7 || days.some((d) => d.spend === null || d.value === null)) return [];
  const known = days as Array<{ spend: bigint; value: bigint }>;
  const below = (spend: bigint, value: bigint) => spend > 0n && value * BigInt(marginBp) < spend * 10_000n;
  const spend = known.reduce((a, d) => a + d.spend, 0n);
  const value = known.reduce((a, d) => a + d.value, 0n);
  if (spend < BigInt(minSpendMajor) * 10n ** BigInt(minorUnitDigits(currency))) return [];
  if (!below(spend, value) || !known.every((d) => below(d.spend, d.value))) return [];
  return [{ kind: "below_break_even", details: {
    currency, spend_minor: String(spend), value_minor: String(value), gross_margin_pct: margin, days: days.length,
  } }];
}

/** orders_stopped for one store's 8 days (the 7 before `day`, then `day`); null = no stored row. Pure; exported for tests. */
export function orderRules(
  prior: Array<number | null>, day: { orders: number; cancelled: number } | null, minPrior: number = MIN_PRIOR_ORDERS,
): Array<{ kind: "orders_stopped" | "orders_dropped"; details: AlertDetails }> {
  if (prior.length !== 7 || prior.some((v) => v === null) || !day) return [];
  const known = prior as number[];
  const total = known.reduce((a, b) => a + b, 0);
  if (known.some((v) => v === 0)) return [];
  const details = { prior_orders: total, prior_days: 7, orders: day.orders, cancelled_orders: day.cancelled };
  if (day.orders === 0) return total >= minPrior ? [{ kind: "orders_stopped", details }] : [];
  // day <= p% x (total / 7)  <=>  day x 700 <= p x total (exact)
  if (total >= DROP_MIN_PRIOR_ORDERS && day.orders * 700 <= DROP_MAX_PCT * total) return [{ kind: "orders_dropped", details }];
  return [];
}

export async function detectAlerts(db: SqlExecutor, args: { day: string; now?: Date }): Promise<NewAlert[]> {
  const { day } = args;
  const now = args.now ?? new Date();
  const first = addDays(day, -7);
  const accounts = (await db.query(
    `select id, workspace_id, client_id, currency, platform, timezone from public.ad_accounts
     where status = 'active' and external_id <> $1 order by id`,
    [DEMO_EXTERNAL_ID],
  )) as Account[];
  if (accounts.length === 0) return [];
  const ids = accounts.map((a) => a.id);

  // Latest refresh per account, and its last success.
  const latest = await db.query(
    `select distinct on (ad_account_id) ad_account_id, status, error_code,
            (select max(s.finished_at) from public.sync_runs s
              where s.ad_account_id = r.ad_account_id and s.status = 'succeeded' and s.kind <> 'intraday') as last_succeeded_at
     from public.sync_runs r
     where r.ad_account_id = any($1::uuid[]) and r.kind <> 'intraday' and r.status <> 'running'
     order by ad_account_id, started_at desc`,
    [ids],
  );
  // Which accounts have succeeded refreshes reaching over all 8 days.
  const covered = new Set((await db.query(
    `select ad_account_id from public.sync_runs
     where ad_account_id = any($1::uuid[]) and status = 'succeeded' and kind <> 'intraday'
     group by ad_account_id having min(date_from) <= $2::date and max(date_to) >= $3::date`,
    [ids, first, day],
  )).map((r) => r.ad_account_id as string));
  // Spend per account and day (campaign rows, like the dashboard); "known" only when every row has a spend.
  const spend = await db.query(
    `select ad_account_id, date::text as date, count(*)::int as n, count(spend_minor)::int as n_spend,
            coalesce(sum(spend_minor), 0)::text as spend, count(distinct currency)::int as currencies, max(currency) as currency,
            count(purchase_value_minor)::int as n_web, coalesce(sum(purchase_value_minor), 0)::text as web,
            count(app_purchase_value_minor)::int as n_app, coalesce(sum(app_purchase_value_minor), 0)::text as app,
            count(shop_revenue_minor)::int as n_shop, coalesce(sum(shop_revenue_minor), 0)::text as shop
     from public.metric_daily
     where ad_account_id = any($1::uuid[]) and level = 'campaign' and date between $2::date and $3::date
     group by ad_account_id, date`,
    [ids, first, day],
  );

  // Clients' gross margins and purchase value sources (ADR-035/038), for below_break_even.
  const econ = new Map((await db.query(
    `select client_id, gross_margin_pct::text as margin, value_sources from public.client_economics
     where client_id = any($1::uuid[]) and gross_margin_pct is not null`,
    [[...new Set(accounts.map((a) => a.client_id))]],
  )).map((r) => [r.client_id as string, { margin: r.margin as string, sources: (r.value_sources as string[] | null) ?? ["website"] }]));

  const settings = await loadAlertSettings(db, [...new Set(accounts.map((a) => a.client_id))]);

  const candidates: Candidate[] = [];
  for (const a of accounts) {
    const set = settings.get(a.client_id) ?? DEFAULT_ALERT_SETTINGS;
    const run = latest.find((r) => r.ad_account_id === a.id);
    if (run?.status === "failed") {
      candidates.push({ target: adTarget(a), kind: "sync_failing", details: {
        error_code: run.error_code ?? null,
        last_succeeded_at: run.last_succeeded_at ? new Date(run.last_succeeded_at).toISOString() : null,
      } });
      continue; // the day's data may be incomplete: no spend rules
    }
    if (!covered.has(a.id)) continue;
    // An account in a time zone west of Riyadh may still be in `day` at check time: its figures aren't final.
    if (!dayEndedIn(a.timezone, day, now)) continue;
    const rows = spend.filter((r) => r.ad_account_id === a.id);
    if (rows.some((r) => r.currencies > 1)) continue;
    const currency = (rows[0]?.currency as string | undefined)?.trim() ?? a.currency;
    if (!currency || rows.some((r) => (r.currency as string).trim() !== currency)) continue;
    // No rows for a covered day = no delivery that day.
    const on = (d: string): bigint | null => {
      const r = rows.find((x) => x.date === d);
      return !r ? 0n : r.n_spend < r.n ? null : BigInt(r.spend);
    };
    const prior = Array.from({ length: 7 }, (_, i) => on(addDays(first, i)));
    for (const hit of spendRules(prior, on(day), currency, set)) candidates.push({ target: adTarget(a), ...hit });

    const e = econ.get(a.client_id);
    const marginBp = marginBasisPoints(e?.margin);
    if (e && marginBp !== null) {
      // As in reports: in-app and TikTok Shop values are TikTok metrics; other platforms count their own purchase value.
      const sources = a.platform === "tiktok" ? e.sources.filter((x) => x === "website" || x === "app" || x === "shop") : ["website"];
      const used = sources.length ? sources : ["website"];
      const valueOn = (d: string): bigint | null => {
        const r = rows.find((x) => x.date === d);
        if (!r) return 0n; // no delivery that day
        const parts = used.map((src) => (src === "app" ? [r.n_app, r.app] : src === "shop" ? [r.n_shop, r.shop] : [r.n_web, r.web]) as [number, string]);
        return parts.every(([n]) => n === r.n) ? parts.reduce((t, [, v]) => t + BigInt(v), 0n) : null;
      };
      const n = set.breakEvenDays;
      const days = Array.from({ length: n }, (_, i) => addDays(day, i - (n - 1))).map((d) => ({ spend: on(d), value: valueOn(d) }));
      for (const hit of breakEvenRule(days, marginBp, currency, e.margin, set.breakEvenMinSpendMajor)) candidates.push({ target: adTarget(a), ...hit });
    }
  }
  return record(db, day, candidates, settings);
}

const adTarget = (a: Account): Target => ({ workspace_id: a.workspace_id, client_id: a.client_id, ad_account_id: a.id, store_connection_id: null });

/**
 * Store alerts (ADR-064), run after the morning store job for `day` (the day that just ended, Riyadh).
 * Only active-or-failing connected stores; each store's figures in its own currency are not needed (orders only).
 */
export async function detectStoreAlerts(db: SqlExecutor, args: { day: string }): Promise<NewAlert[]> {
  const { day } = args;
  const first = addDays(day, -7);
  const stores = await db.query(
    `select id, workspace_id, client_id, status, last_error_code, last_synced_at,
            (last_synced_at is null or last_synced_at < now() - make_interval(hours => $1)) as stale,
            connected_at < now() - make_interval(hours => $1) as settled
     from public.store_connections order by id`,
    [STORE_STALE_HOURS],
  );
  if (stores.length === 0) return [];
  const days = await db.query(
    `select connection_id, date::text as date, orders, cancelled_orders, currency, net_sales_minor::text as net
     from public.store_sales_daily where connection_id = any($1::uuid[]) and date between $2::date and $3::date`,
    [stores.map((s) => s.id), first, day],
  );
  // For overall ROAS: the clients' margins, and all channels' ad spend per client and day (campaign rows).
  const clientIds = [...new Set(stores.map((s) => s.client_id as string))];
  const margins = new Map((await db.query(
    "select client_id, gross_margin_pct::text as margin from public.client_economics where client_id = any($1::uuid[]) and gross_margin_pct is not null",
    [clientIds],
  )).map((r) => [r.client_id as string, r.margin as string]));
  const settings = await loadAlertSettings(db, clientIds);
  const beFirst = addDays(day, -6); // the longest window a client can choose (7 days)
  const adSpend = margins.size === 0 ? [] : await db.query(
    `select m.client_id, m.date::text as date, count(*)::int as n, count(m.spend_minor)::int as n_spend,
            coalesce(sum(m.spend_minor), 0)::text as spend, count(distinct m.currency)::int as currencies, max(m.currency) as currency
     from public.metric_daily m join public.ad_accounts a on a.id = m.ad_account_id and a.external_id <> $4
     where m.client_id = any($1::uuid[]) and m.level = 'campaign' and m.date between $2::date and $3::date
     group by m.client_id, m.date`,
    [[...margins.keys()], beFirst, day, DEMO_EXTERNAL_ID],
  );
  const candidates: Candidate[] = [];
  for (const s of stores) {
    const target: Target = { workspace_id: s.workspace_id, client_id: s.client_id, ad_account_id: null, store_connection_id: s.id };
    const set = settings.get(s.client_id) ?? DEFAULT_ALERT_SETTINGS;
    // A store connected in the last day and a half hasn't had a morning job yet: not "stale".
    if (s.status === "needs_reauth" || s.last_error_code || (s.stale && s.settled)) {
      candidates.push({ target, kind: "store_sync_failing", details: {
        error_code: s.last_error_code ?? null,
        last_synced_at: s.last_synced_at ? new Date(s.last_synced_at).toISOString() : null,
        needs_reauth: s.status === "needs_reauth",
      } });
      continue; // its figures may be incomplete: no order rules
    }
    const rows = days.filter((r) => r.connection_id === s.id);
    const at = (d: string) => rows.find((r) => r.date === d);
    const prior = Array.from({ length: 7 }, (_, i) => at(addDays(first, i))?.orders ?? null) as Array<number | null>;
    const r = at(day);
    for (const hit of orderRules(prior, r ? { orders: r.orders, cancelled: r.cancelled_orders } : null, set.ordersMinPrior)) candidates.push({ target, ...hit });

    const margin = margins.get(s.client_id);
    const marginBp = marginBasisPoints(margin);
    if (margin && marginBp !== null) {
      const window = Array.from({ length: set.breakEvenDays }, (_, i) => addDays(day, i - (set.breakEvenDays - 1)));
      const currency = (at(day)?.currency as string | undefined)?.trim();
      const spendOn = (d: string): bigint | null => {
        const a = adSpend.find((x) => x.client_id === s.client_id && x.date === d);
        if (!a) return 0n; // no ads delivered that day
        return a.currencies === 1 && (a.currency as string).trim() === currency && a.n_spend === a.n ? BigInt(a.spend) : null;
      };
      const netOn = (d: string): bigint | null => {
        const x = at(d);
        return x && (x.currency as string).trim() === currency ? BigInt(x.net) : null;
      };
      if (currency) {
        for (const hit of breakEvenRule(window.map((d) => ({ spend: spendOn(d), value: netOn(d) })), marginBp, currency, margin, set.breakEvenMinSpendMajor)) {
          candidates.push({ target, kind: "store_below_break_even", details: hit.details });
        }
      }
    }
  }
  return record(db, day, candidates, settings);
}

/**
 * Store the day's alerts (once per target, kind and day), mark continuing ones, and purge old rows.
 * Kinds a client switched off (ADR-067) are dropped here.
 */
async function record(db: SqlExecutor, day: string, all: Candidate[], settings: Map<string, AlertSettings>): Promise<NewAlert[]> {
  const candidates = all.filter((c) => !(settings.get(c.target.client_id) ?? DEFAULT_ALERT_SETTINGS).disabledKinds.includes(c.kind));

  const created: NewAlert[] = [];
  for (const c of candidates) {
    const t = c.target;
    const store = t.store_connection_id !== null;
    // The same alert in the last few days: this is a continuing one (keep its first day, don't email again).
    // Looking back CONTINUING_LOOKBACK_DAYS, not just yesterday, so a missed check (cron outage, timeout) doesn't
    // make it look new and email it again.
    const [before] = await db.query(
      `select date::text as date, details from public.client_alerts
       where ${store ? "store_connection_id" : "ad_account_id"} = $1 and kind = $2 and date between $3::date and $4::date
       order by date desc limit 1`,
      [store ? t.store_connection_id : t.ad_account_id, c.kind, addDays(day, -CONTINUING_LOOKBACK_DAYS), addDays(day, -1)],
    );
    const details: AlertDetails = before ? { ...c.details, since: (before.details?.since as string | undefined) ?? before.date } : c.details;
    const [row] = await db.query(
      `insert into public.client_alerts (workspace_id, client_id, ad_account_id, store_connection_id, kind, date, details, notified_at)
       values ($1, $2, $3, $4, $5, $6::date, $7, case when $8 then now() end)
       on conflict (${store ? "store_connection_id" : "ad_account_id"}, kind, date) do nothing
       returning id, workspace_id, client_id, ad_account_id, store_connection_id, kind, date::text as date, details`,
      [t.workspace_id, t.client_id, t.ad_account_id, t.store_connection_id, c.kind, day, JSON.stringify(details), Boolean(before)],
    );
    if (row) created.push(row as NewAlert);
  }
  await db.query("delete from public.client_alerts where date < $1::date", [addDays(day, -ALERT_RETENTION_DAYS)]);
  return created;
}
