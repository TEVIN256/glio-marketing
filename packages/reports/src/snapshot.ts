import { assertIsoDate, sha256OfJson, addDays, daysInclusive, sameHijriDatesYearBefore, todayIn } from "@glio/core";
import { type SqlExecutor, clientValueSources } from "@glio/sync";
import { type CommentaryModel, type CommentaryResult, generateCommentary } from "./commentary.ts";
import { type ChannelTotals, type Figure, type ReportModel, type StoreTotals, buildReport, buildStoreFigures } from "./figures.ts";
import type { Digits } from "./format.ts";

type Sum = bigint | null | "partial";

/** Sum one metric across rows: null if no row has it, "partial" if only some do. */
function summed(n: number, nonNull: number, total: string | null, scale = false): Sum {
  if (n === 0) return 0n; // no rows: nothing was delivered in the period
  if (nonNull === 0) return null;
  if (nonNull < n) return "partial";
  const text = total ?? "0";
  if (!scale) return BigInt(text);
  const [whole = "0", frac = ""] = text.split(".");
  return BigInt(whole + frac.padEnd(4, "0").slice(0, 4)); // numeric(20,4) sum has at most 4 decimals
}

/** The sums selected for a group of metric_daily rows (shared by channel and campaign totals). */
const SUMS_SQL = `count(*)::int as n,
            count(m.spend_minor)::int as n_spend, sum(m.spend_minor)::text as spend,
            count(m.impressions)::int as n_impr, sum(m.impressions)::text as impressions,
            count(m.clicks)::int as n_clicks, sum(m.clicks)::text as clicks,
            count(m.conversions)::int as n_conv, sum(m.conversions)::text as conversions,
            count(m.purchase_value_minor)::int as n_value, sum(m.purchase_value_minor)::text as purchase_value,
            count(m.app_purchase_value_minor)::int as n_app, sum(m.app_purchase_value_minor)::text as app_value,
            count(m.shop_revenue_minor)::int as n_shop, sum(m.shop_revenue_minor)::text as shop_revenue,
            array_agg(distinct m.raw_payload_id order by m.raw_payload_id) as raw_ids`;

// `r` is a database row with the columns selected by SUMS_SQL plus platform and currency.
function totalsFromRow(r: any, scope: string, sources: string[], reconciliation: ChannelTotals["reconciliation"]): ChannelTotals {
  return {
    scope,
    currency: r.currency,
    rows: r.n,
    spendMinor: summed(r.n, r.n_spend, r.spend),
    impressions: summed(r.n, r.n_impr, r.impressions),
    clicks: summed(r.n, r.n_clicks, r.clicks),
    conversionsScaled: summed(r.n, r.n_conv, r.conversions, true),
    // In-app and TikTok Shop values are TikTok metrics: other platforms count their own purchase value only.
    purchaseValueMinor: combine((r.platform === "tiktok" ? sources : ["website"]).map((s) =>
      s === "app" ? summed(r.n, r.n_app, r.app_value) : s === "shop" ? summed(r.n, r.n_shop, r.shop_revenue) : summed(r.n, r.n_value, r.purchase_value))),
    rawPayloadIds: (r.raw_ids as Array<string | number>).map(Number),
    reconciliation,
  };
}

/** How many campaigns a report lists (the slide's table holds this many rows). */
export const TOP_CAMPAIGNS = 8;

/** A campaign's figure scope: "campaign:<platform>:<platform campaign id>". */
export const campaignScope = (platform: string, campaignId: string) => `campaign:${platform}:${campaignId}`;

/**
 * Per-campaign totals for a period, built exactly like the channel totals (same sums, same value sources).
 * With `only`, just those campaign scopes (used for the previous period of the campaigns a report lists).
 */
export async function loadCampaignTotals(
  db: SqlExecutor,
  clientId: string,
  period: { from: string; to: string },
  only?: string[],
): Promise<Array<{ totals: ChannelTotals; platform: string; name: string | null }>> {
  const sources = await clientValueSources(db, clientId);
  const rows = await db.query(
    `select m.platform, m.currency, m.entity_id,
            (array_agg(m.entity_name order by m.date desc) filter (where m.entity_name is not null))[1] as name,
            ${SUMS_SQL}
     from public.metric_daily m
     where m.client_id = $1 and m.level = 'campaign' and m.date between $2 and $3
       and ($4::text[] is null or 'campaign:' || m.platform || ':' || m.entity_id = any($4::text[]))
     group by m.platform, m.currency, m.entity_id`,
    [clientId, period.from, period.to, only ?? null],
  );
  return rows.map((r) => ({
    totals: totalsFromRow(r, campaignScope(r.platform, r.entity_id), sources, "unchecked"),
    platform: r.platform as string,
    name: (r.name as string | null) ?? null,
  }));
}

/** Highest spend first; a campaign whose spend isn't fully known goes last. Ties: purchase value, then scope. */
function bySpend(a: ChannelTotals, b: ChannelTotals): number {
  const key = (v: ChannelTotals["spendMinor"] | undefined) => (typeof v === "bigint" ? v : -1n);
  const d = key(b.spendMinor) - key(a.spendMinor) || key(b.purchaseValueMinor) - key(a.purchaseValueMinor);
  return d > 0n ? 1 : d < 0n ? -1 : a.scope < b.scope ? -1 : 1;
}

/** The campaigns that spent in the period, top `TOP_CAMPAIGNS` by spend, as report figures. */
export async function topCampaigns(
  db: SqlExecutor, clientId: string, period: { from: string; to: string }, digits: Digits,
): Promise<NonNullable<ReportModel["campaigns"]> | null> {
  const all = (await loadCampaignTotals(db, clientId, period)).filter((c) => c.totals.spendMinor !== 0n);
  if (all.length === 0) return null;
  const top = all.sort((a, b) => bySpend(a.totals, b.totals)).slice(0, TOP_CAMPAIGNS);
  const figures = buildReport({ period, channels: top.map((c) => c.totals), total: null, digits }).figures;
  return {
    count: all.length,
    top: top.map((c) => ({ scope: c.totals.scope, platform: c.platform, name: c.name, figures: figures.filter((f) => f.scope === c.totals.scope) })),
  };
}

/**
 * The client's store sales for a period (ADR-053): null without a store; `missing` unless GLIO has the store's
 * figures for EVERY day of the period in one currency (a partly synced month would understate sales).
 */
export async function loadStoreTotals(
  db: SqlExecutor, clientId: string, period: { from: string; to: string },
): Promise<null | { platform: string; name: string | null; missing: { daysWithData: number; periodDays: number } }
  | { platform: string; name: string | null; totals: StoreTotals; cancelledOrders: number; partialRefunds: number }> {
  const [c] = await db.query("select id, platform, name from public.store_connections where client_id = $1 order by platform limit 1", [clientId]);
  if (!c) return null;
  const [s] = await db.query(
    `select count(*)::int as days, count(distinct currency)::int as currencies, min(currency) as currency,
            coalesce(sum(orders), 0)::text as orders, coalesce(sum(net_sales_minor), 0)::text as net,
            coalesce(sum(cancelled_orders), 0)::int as cancelled, coalesce(sum(partially_refunded_orders), 0)::int as partial,
            coalesce(array_agg(distinct raw_payload_id order by raw_payload_id), '{}') as raw_ids
     from public.store_sales_daily where connection_id = $1 and date between $2 and $3`,
    [c.id, period.from, period.to],
  );
  const periodDays = daysInclusive(period.from, period.to);
  const head = { platform: c.platform as string, name: (c.name as string | null) ?? null };
  if (s!.days < periodDays || s!.currencies !== 1) return { ...head, missing: { daysWithData: s!.days, periodDays } };
  return {
    ...head,
    totals: { currency: s!.currency, orders: BigInt(s!.orders), netSalesMinor: BigInt(s!.net), storePayloadIds: (s!.raw_ids as Array<string | number>).map(Number) },
    cancelledOrders: s!.cancelled, partialRefunds: s!.partial,
  };
}

/** The ad spend a report's overall ROAS divides by: all channels (the total), or the only channel. */
export function headlineSpend(figures: Figure[]): Figure | undefined {
  const total = figures.find((f) => f.scope === "total" && f.metric === "spend");
  if (total) return total;
  const spends = figures.filter((f) => f.metric === "spend");
  return spends.length === 1 ? spends[0] : undefined;
}

/** Load per-channel totals for a client and period, with the raw payloads behind them. */
export async function loadChannelTotals(
  db: SqlExecutor,
  clientId: string,
  period: { from: string; to: string },
): Promise<{ channels: ChannelTotals[]; total: ChannelTotals | null; valueSources: string[] }> {
  const sources = await clientValueSources(db, clientId);
  const rows = await db.query(
    `select m.platform, m.currency, ${SUMS_SQL}
     from public.metric_daily m
     where m.client_id = $1 and m.level = 'campaign' and m.date between $2 and $3
     group by m.platform, m.currency
     order by m.platform, m.currency`,
    [clientId, period.from, period.to],
  );
  const recon = await db.query(
    `select a.platform, l.status
     from public.reconciliation_latest l join public.ad_accounts a on a.id = l.ad_account_id
     where l.client_id = $1`,
    [clientId],
  );
  const reconFor = (platform: string): ChannelTotals["reconciliation"] => {
    const statuses = recon.filter((r) => r.platform === platform).map((r) => r.status as string);
    if (statuses.length === 0) return "unchecked";
    return statuses.includes("drift") ? "drift" : statuses.includes("not_comparable") ? "not_comparable" : "ok";
  };

  const platformsWithManyCurrencies = new Set(
    rows.map((r) => r.platform).filter((p, i, all) => all.indexOf(p) !== i),
  );
  const channels: ChannelTotals[] = rows.map((r) =>
    totalsFromRow(r, platformsWithManyCurrencies.has(r.platform) ? `${r.platform}_${r.currency}` : r.platform, sources, reconFor(r.platform)));

  if (channels.length <= 1) return { channels, total: null, valueSources: sources };
  const currencies = new Set(channels.map((c) => c.currency));
  const add = (pick: (c: ChannelTotals) => Sum): Sum => {
    let total = 0n;
    for (const c of channels) {
      const v = pick(c);
      if (v === null || v === "partial") return v === null ? null : "partial";
      total += v;
    }
    return total;
  };
  const total: ChannelTotals = {
    scope: "total",
    currency: currencies.size === 1 ? channels[0]!.currency : null,
    rows: channels.reduce((s, c) => s + c.rows, 0),
    spendMinor: add((c) => c.spendMinor),
    impressions: add((c) => c.impressions),
    clicks: add((c) => c.clicks),
    conversionsScaled: add((c) => c.conversionsScaled),
    purchaseValueMinor: add((c) => c.purchaseValueMinor ?? null),
    rawPayloadIds: [...new Set(channels.flatMap((c) => c.rawPayloadIds))].sort((a, b) => a - b),
    reconciliation: channels.some((c) => c.reconciliation === "drift") ? "drift" : "ok",
  };
  return { channels, total, valueSources: sources };
}

/** Sum of the client's value sources: any "not provided" source makes it not provided; any partial, partial. */
export function combine(parts: Sum[]): Sum {
  let total = 0n;
  for (const p of parts) {
    if (p === null) return null;
    if (p === "partial") return "partial";
    total += p;
  }
  return total;
}

export interface SnapshotDeps {
  db: SqlExecutor;
  model: CommentaryModel | null;
}

export interface SnapshotArgs {
  clientId: string;
  dateFrom: string;
  dateTo: string;
  digits?: Digits;
  createdBy?: string; // auth user id
  createdByLabel?: string; // e.g. "scheduler"
  /** Compare with the period just before (default) or the same Hijri dates a Hijri year earlier (ADR-061). */
  compare?: ComparisonBasis;
}

export type ComparisonBasis = "previous" | "hijri_year";

/** The period a report is compared with. */
export function comparisonPeriodOf(p: { from: string; to: string }, basis: ComparisonBasis = "previous"): { from: string; to: string } {
  return basis === "hijri_year" ? sameHijriDatesYearBefore(p.from, p.to) : previousPeriodOf(p);
}

export interface SnapshotResult {
  snapshotId: string;
  commentaryId: string;
  report: ReportModel;
  reportSha256: string;
  commentary: CommentaryResult;
}

/**
 * Build a client's report for a period, generate (and validate) the
 * commentary, and store both as permanent records. What is stored is exactly
 * what the client will be shown.
 */
/** The period of equal length just before `p`. */
export function previousPeriodOf(p: { from: string; to: string }): { from: string; to: string } {
  const days = daysInclusive(p.from, p.to);
  return { from: addDays(p.from, -days), to: addDays(p.from, -1) };
}

/**
 * True when every active ad account of the client has succeeded (non-intraday) syncs reaching from the start to
 * the end of `p`. Without that, a comparison could show a jump that is only missing data (e.g. an account
 * connected halfway through), so the report leaves the comparison out.
 */
export async function previousPeriodSynced(db: SqlExecutor, clientId: string, p: { from: string; to: string }): Promise<boolean> {
  const rows = await db.query(
    `select min(r.date_from)::text as first, max(r.date_to)::text as last
     from public.ad_accounts a
     left join public.sync_runs r on r.ad_account_id = a.id and r.status = 'succeeded' and r.kind <> 'intraday'
     where a.client_id = $1 and a.status = 'active'
     group by a.id`,
    [clientId],
  );
  return rows.length > 0 && rows.every((r) => r.first !== null && r.first <= p.from && r.last >= p.to);
}

export async function createReportSnapshot(deps: SnapshotDeps, args: SnapshotArgs): Promise<SnapshotResult> {
  assertIsoDate(args.dateFrom);
  assertIsoDate(args.dateTo);
  if (args.dateTo < args.dateFrom) throw new Error("Report period ends before it starts");
  // A report covers finished days only: today (Riyadh) is still running and later days have no data yet.
  if (args.dateTo >= todayIn("Asia/Riyadh")) {
    throw Object.assign(new Error("Report period must end yesterday or earlier"), { code: "REPORT_PERIOD_NOT_OVER" });
  }
  if (!args.createdBy && !args.createdByLabel) throw new Error("A snapshot needs a creator (user id or label)");

  const [client] = await deps.db.query("select id, workspace_id from public.clients where id = $1", [args.clientId]);
  if (!client) throw new Error(`Client ${args.clientId} not found`);

  const period = { from: args.dateFrom, to: args.dateTo };
  const { channels, total, valueSources } = await loadChannelTotals(deps.db, args.clientId, period);
  const current = buildReport({ period, channels, total, valueSources, digits: args.digits ?? "latn" });
  // Top campaigns (ADR-052): stored next to the channel figures.
  const digits = args.digits ?? "latn";
  const campaigns = await topCampaigns(deps.db, args.clientId, period, digits);
  const basis = args.compare === "hijri_year" ? "hijri_year" : "previous";
  const previous = comparisonPeriodOf(period, basis);
  let report: ReportModel = campaigns ? { ...current, campaigns } : current;
  // Store sales (ADR-053).
  const store = await loadStoreTotals(deps.db, args.clientId, period);
  if (store && "totals" in store) {
    report = { ...report, store: {
      platform: store.platform, name: store.name, cancelledOrders: store.cancelledOrders, partialRefunds: store.partialRefunds,
      figures: buildStoreFigures(store.totals, headlineSpend(current.figures), digits),
    } };
  } else if (store) {
    report = { ...report, storeMissing: store.missing };
  }
  // The commentary is written from this period's figures - channels, top campaigns and store (ADR-054) - before
  // the comparison is attached: it never states a change, so it never sees the previous period.
  const commentary = await generateCommentary(deps.model, report);
  if (await previousPeriodSynced(deps.db, args.clientId, previous)) {
    const prevFigures = buildReport({ ...(await loadChannelTotals(deps.db, args.clientId, previous)), period: previous, digits }).figures;
    // The same campaigns in the previous period (a campaign that didn't run then has no figures, so no change is shown).
    const prevCampaigns = campaigns
      ? buildReport({
          period: previous, total: null, digits,
          channels: (await loadCampaignTotals(deps.db, args.clientId, previous, campaigns.top.map((c) => c.scope))).map((c) => c.totals),
        }).figures
      : [];
    // The store in the previous period: only when it was synced for all of that period too.
    const prevStore = report.store ? await loadStoreTotals(deps.db, args.clientId, previous) : null;
    report = {
      ...report,
      comparison: {
        period: previous, figures: prevFigures,
        ...(prevStore && "totals" in prevStore ? { store: buildStoreFigures(prevStore.totals, headlineSpend(prevFigures), digits) } : {}),
        ...(campaigns ? { campaigns: campaigns.top.map((c) => ({ scope: c.scope, figures: prevCampaigns.filter((f) => f.scope === c.scope) })) } : {}),
      },
    };
  } else {
    report = { ...report, comparisonMissing: "not_synced" };
  }
  // Recorded after the commentary was written, like the comparison itself.
  if (basis === "hijri_year") report = { ...report, comparisonBasis: "hijri_year" };
  const reportSha256 = sha256OfJson(report);

  const ids = await deps.db.transaction(async (q) => {
    const [c] = await q(
      `insert into public.ai_commentary
         (workspace_id, client_id, input, input_sha256, prompt_version, system_prompt_sha256, model, source, text_ar, text_en, attempts)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
      [
        client.workspace_id, client.id, JSON.stringify(commentary.input), commentary.inputSha256, commentary.promptVersion,
        commentary.systemPromptSha256, commentary.model, commentary.source, commentary.ar, commentary.en,
        JSON.stringify(commentary.attempts),
      ],
    );
    const [s] = await q(
      `insert into public.report_snapshots
         (workspace_id, client_id, date_from, date_to, report, report_sha256, commentary_id, created_by, created_by_label)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [
        client.workspace_id, client.id, period.from, period.to, JSON.stringify(report), reportSha256, c!.id,
        args.createdBy ?? null, args.createdByLabel ?? null,
      ],
    );
    return { snapshotId: s!.id as string, commentaryId: c!.id as string };
  });

  return { ...ids, report, reportSha256, commentary };
}
