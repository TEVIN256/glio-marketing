import { type Digits, formatDecimal, formatMoney, formatPercent, roundRatio, trimDecimal } from "./format.ts";

/**
 * A report is a list of FIGURES. Every figure has a stable id, an exact
 * value (or an explicit reason it has none), its display text in English and
 * Arabic, and the raw platform payloads it was computed from.
 *
 * Base metrics (spend, impressions, clicks, conversions, purchase value) are
 * sums of stored daily rows. Derived metrics (CTR, CPC, CPA, ROAS) are computed here from exact
 * integers; only their DISPLAY is rounded (half-up), and the exact numerator
 * and denominator are kept in the figure.
 */

export type MetricId = "spend" | "impressions" | "clicks" | "conversions" | "purchase_value" | "ctr" | "cpc" | "cpa" | "roas"
  // Store sales (ADR-053): what the store itself sold, and net sales per riyal of all ad spend.
  | "store_net_sales" | "store_orders" | "store_aov" | "overall_roas";
export type FigureStatus = "value" | "not_provided" | "not_applicable";

export type FigureValue =
  | { kind: "money"; minor: string; currency: string }
  | { kind: "count"; value: string }
  | { kind: "decimal"; value: string }
  | { kind: "ratio"; numerator: string; denominator: string; unit: "percent" | "money_minor" | "multiple"; currency?: string; display: string };

export interface Figure {
  id: string; // e.g. "tiktok.spend", "total.ctr"
  scope: string; // platform id or "total"
  metric: MetricId;
  status: FigureStatus;
  value?: FigureValue;
  display?: { en: string; ar: string };
  reason?: string; // why there is no value
  rawPayloadIds: number[];
  /** Store figures (ADR-053): the archived store order lists (`store_payloads`) the figure was computed from. */
  storePayloadIds?: number[];
}

/** Sums for one platform (or the total) as loaded from metric_daily. */
export interface ChannelTotals {
  scope: string;
  currency: string | null; // null when channels with different currencies are combined
  rows: number;
  spendMinor: bigint | null | "partial";
  impressions: bigint | null | "partial";
  clicks: bigint | null | "partial";
  conversionsScaled: bigint | null | "partial"; // conversions x 10^4
  /** Platform-reported purchase value in minor units (TikTok: website purchases). Optional: older callers omit it. */
  purchaseValueMinor?: bigint | null | "partial";
  rawPayloadIds: number[];
  reconciliation: "ok" | "drift" | "not_comparable" | "unchecked";
}

export interface ReportModel {
  version: 1;
  period: { from: string; to: string };
  currency: string | null;
  digits: Digits;
  channels: Array<{ scope: string; currency: string | null; reconciliation: ChannelTotals["reconciliation"] }>;
  figures: Figure[];
  /** Which sales count as purchase value (website / app / shop). Absent in reports made before 2026-11-27 = website. */
  valueSources?: string[];
  /**
   * The comparison period (by default the equal-length period just before; see `comparisonBasis`), built the same
   * way, for "vs previous period" (ADR-051). Present only when GLIO's sync history covers that whole period; reports made before 2026-12-06 have neither field.
   */
  comparison?: {
    period: { from: string; to: string };
    figures: Figure[];
    /** Store figures for the previous period, when the store was synced for all of it. */
    store?: Figure[];
    /** The listed campaigns in the previous period, by scope (since 2026-12-07; empty figures = didn't run then). */
    campaigns?: Array<{ scope: string; figures: Figure[] }>;
  };
  /** Why a report made since 2026-12-06 has no comparison: GLIO hasn't synced the whole previous period. */
  comparisonMissing?: "not_synced";
  /**
   * What the comparison is against (ADR-061). Absent = the equal-length period just before. "hijri_year" = the
   * same Hijri dates one Hijri year earlier (Ramadan 1447 vs Ramadan 1446), set whether or not that was synced.
   */
  comparisonBasis?: "hijri_year";
  /**
   * Top campaigns by spend (ADR-052, reports made since 2026-12-07): `count` campaigns spent in the period, `top`
   * lists the highest-spending ones. Their figures are built like the channel figures (scope
   * "campaign:<platform>:<id>") and cite the raw payloads they came from. The name is the latest one synced.
   */
  campaigns?: { count: number; top: Array<{ scope: string; platform: string; name: string | null; figures: Figure[] }> };
  /**
   * Store sales (ADR-053, reports made since 2026-12-07): only when GLIO has the store's figures for every day of
   * the period. Figures have scope "store". Cancelled orders are left out; partial refunds are counted, not deducted.
   */
  store?: { platform: string; name: string | null; figures: Figure[]; cancelledOrders: number; partialRefunds: number };
  /** A store is connected but GLIO doesn't have every day of the period yet: why the report has no store figures. */
  storeMissing?: { daysWithData: number; periodDays: number };
}

/** The order figures are shown in everywhere (dashboard tiles, report page, shared page, email). */
export const METRIC_ORDER: MetricId[] = ["spend", "purchase_value", "roas", "conversions", "cpa", "impressions", "clicks", "ctr", "cpc"];

export const METRIC_LABELS: Record<MetricId, { en: string; ar: string }> = {
  spend: { en: "Spend", ar: "الإنفاق" },
  impressions: { en: "Impressions", ar: "مرات الظهور" },
  clicks: { en: "Clicks", ar: "النقرات" },
  conversions: { en: "Conversions", ar: "التحويلات" },
  purchase_value: { en: "Purchase value", ar: "قيمة المشتريات" },
  ctr: { en: "Click-through rate", ar: "نسبة النقر إلى الظهور" },
  cpc: { en: "Cost per click", ar: "تكلفة النقرة" },
  cpa: { en: "Cost per conversion", ar: "تكلفة التحويل" },
  roas: { en: "Return on ad spend", ar: "العائد على الإنفاق الإعلاني" },
  store_net_sales: { en: "Store net sales", ar: "صافي مبيعات المتجر" },
  store_orders: { en: "Orders", ar: "الطلبات" },
  store_aov: { en: "Average order value", ar: "متوسط قيمة الطلب" },
  overall_roas: { en: "Overall return on ad spend", ar: "العائد الإجمالي على الإنفاق الإعلاني" },
};

const SOURCE_LABELS: Record<string, { en: string; ar: string }> = {
  website: { en: "website", ar: "الموقع" },
  app: { en: "app", ar: "التطبيق" },
  shop: { en: "TikTok Shop", ar: "متجر تيك توك" },
};

/** "Purchase value (website + TikTok Shop)" when a report counts more than the website; otherwise the plain label. */
export function metricLabel(metric: MetricId, lang: "en" | "ar", valueSources?: string[]): string {
  const base = METRIC_LABELS[metric][lang];
  if (metric !== "purchase_value" || !valueSources || valueSources.join() === "website") return base;
  const joined = valueSources.map((s) => SOURCE_LABELS[s]?.[lang] ?? s).join(lang === "ar" ? " + " : " + ");
  return `${base} (${joined})`;
}

export const SCOPE_LABELS: Record<string, { en: string; ar: string }> = {
  total: { en: "All channels", ar: "جميع القنوات" },
  store: { en: "Store", ar: "المتجر" },
  zid: { en: "Zid", ar: "زد" },
  salla: { en: "Salla", ar: "سلة" },
  tiktok: { en: "TikTok", ar: "تيك توك" },
  snapchat: { en: "Snapchat", ar: "سناب شات" },
  meta: { en: "Meta", ar: "ميتا" },
  google_ads: { en: "Google Ads", ar: "إعلانات جوجل" },
  google_business_profile: { en: "Google Business Profile", ar: "ملف جوجل التجاري" },
};

const CONV_SCALE = 10_000n;

export function buildReport(args: {
  period: { from: string; to: string };
  channels: ChannelTotals[];
  total: ChannelTotals | null;
  digits: Digits;
  valueSources?: string[];
}): ReportModel {
  const { digits } = args;
  const figures: Figure[] = [];
  const all = args.total ? [...args.channels, args.total] : args.channels;

  for (const c of all) {
    const fig = (metric: MetricId, rest: Omit<Figure, "id" | "scope" | "metric" | "rawPayloadIds">): Figure => ({
      id: `${c.scope}.${metric}`, scope: c.scope, metric, rawPayloadIds: c.rawPayloadIds, ...rest,
    });
    const missing = (metric: MetricId, v: unknown): Figure | null =>
      v === null ? fig(metric, { status: "not_provided", reason: "Not provided by platform" })
      : v === "partial" ? fig(metric, { status: "not_provided", reason: "Not provided by platform for some days" })
      : null;

    // Base metrics
    figures.push(
      missing("spend", c.spendMinor) ??
        (c.currency === null
          ? fig("spend", { status: "not_applicable", reason: "Channels use different currencies" })
          : fig("spend", {
              status: "value",
              value: { kind: "money", minor: String(c.spendMinor), currency: c.currency },
              display: {
                en: formatMoney(c.spendMinor as bigint, c.currency, "en", digits),
                ar: formatMoney(c.spendMinor as bigint, c.currency, "ar", digits),
              },
            })),
    );
    for (const metric of ["impressions", "clicks"] as const) {
      const v = c[metric];
      figures.push(
        missing(metric, v) ??
          fig(metric, {
            status: "value",
            value: { kind: "count", value: String(v) },
            display: { en: formatDecimal(String(v), "en", digits), ar: formatDecimal(String(v), "ar", digits) },
          }),
      );
    }
    const conv = c.conversionsScaled;
    const convText = typeof conv === "bigint" ? trimDecimal(`${conv / CONV_SCALE}.${(conv % CONV_SCALE).toString().padStart(4, "0")}`) : "";
    figures.push(
      missing("conversions", conv) ??
        fig("conversions", {
          status: "value",
          value: { kind: "decimal", value: convText },
          display: { en: formatDecimal(convText, "en", digits), ar: formatDecimal(convText, "ar", digits) },
        }),
    );

    const value = c.purchaseValueMinor ?? null;
    figures.push(
      missing("purchase_value", value) ??
        (c.currency === null
          ? fig("purchase_value", { status: "not_applicable", reason: "Channels use different currencies" })
          : fig("purchase_value", {
              status: "value",
              value: { kind: "money", minor: String(value), currency: c.currency },
              display: {
                en: formatMoney(value as bigint, c.currency, "en", digits),
                ar: formatMoney(value as bigint, c.currency, "ar", digits),
              },
            })),
    );

    // Derived metrics
    const ratio = (
      metric: MetricId,
      num: bigint | null | "partial",
      den: bigint | null | "partial",
      compute: (n: bigint, d: bigint) => FigureValue & { kind: "ratio" },
      zeroReason: string,
    ): Figure => {
      if (typeof num !== "bigint" || typeof den !== "bigint") {
        return fig(metric, { status: "not_provided", reason: "Depends on a figure not provided by platform" });
      }
      if (den === 0n) return fig(metric, { status: "not_applicable", reason: zeroReason });
      const value = compute(num, den);
      return fig(metric, { status: "value", value, display: displayRatio(value, digits) });
    };

    figures.push(
      ratio("ctr", c.clicks, c.impressions, (n, d) => ({
        kind: "ratio", numerator: String(n), denominator: String(d), unit: "percent", display: roundRatio(n * 100n, d, 2),
      }), "No impressions"),
    );
    figures.push(
      c.currency === null
        ? fig("cpc", { status: "not_applicable", reason: "Channels use different currencies" })
        : ratio("cpc", c.spendMinor, c.clicks, (n, d) => ({
            kind: "ratio", numerator: String(n), denominator: String(d), unit: "money_minor", currency: c.currency!, display: roundRatio(n, d, 0),
          }), "No clicks"),
    );
    figures.push(
      c.currency === null
        ? fig("cpa", { status: "not_applicable", reason: "Channels use different currencies" })
        : ratio("cpa", typeof c.spendMinor === "bigint" ? c.spendMinor * CONV_SCALE : c.spendMinor, c.conversionsScaled, (n, d) => ({
            kind: "ratio", numerator: String(n), denominator: String(d), unit: "money_minor", currency: c.currency!, display: roundRatio(n, d, 0),
          }), "No conversions"),
    );
    // ROAS = purchase value / spend, both in minor units of the same currency (e.g. 11.43 = SAR 11.43 per SAR 1).
    figures.push(
      c.currency === null
        ? fig("roas", { status: "not_applicable", reason: "Channels use different currencies" })
        : ratio("roas", value, c.spendMinor, (n, d) => ({
            kind: "ratio", numerator: String(n), denominator: String(d), unit: "multiple", display: roundRatio(n, d, 2),
          }), "No spend"),
    );
  }

  return {
    version: 1,
    period: args.period,
    currency: args.total?.currency ?? args.channels[0]?.currency ?? null,
    digits,
    channels: args.channels.map((c) => ({ scope: c.scope, currency: c.currency, reconciliation: c.reconciliation })),
    figures,
    ...(args.valueSources && args.valueSources.join() !== "website" ? { valueSources: args.valueSources } : {}),
  };
}

function displayRatio(v: FigureValue & { kind: "ratio" }, digits: Digits): { en: string; ar: string } {
  if (v.unit === "percent") return { en: formatPercent(v.display, "en", digits), ar: formatPercent(v.display, "ar", digits) };
  if (v.unit === "multiple") return { en: formatDecimal(v.display, "en", digits), ar: formatDecimal(v.display, "ar", digits) };
  const minor = BigInt(v.display);
  return { en: formatMoney(minor, v.currency!, "en", digits), ar: formatMoney(minor, v.currency!, "ar", digits) };
}

/** What the store sold in a period (sums of `store_sales_daily`, every day of the period present). */
export interface StoreTotals {
  currency: string;
  orders: bigint;
  netSalesMinor: bigint;
  storePayloadIds: number[];
}

/**
 * Store figures: net sales, orders, average order value (net sales / orders) and overall ROAS = net sales / ALL ad
 * spend in the period (the report's headline spend figure: total, or the only channel). Overall ROAS needs that spend
 * in the store's currency (never converted) and cites both the ad payloads and the store payloads.
 */
export function buildStoreFigures(s: StoreTotals, adSpend: Figure | undefined, digits: Digits): Figure[] {
  const base = { scope: "store", rawPayloadIds: [] as number[], storePayloadIds: s.storePayloadIds };
  const money = (minor: bigint) => ({
    en: formatMoney(minor, s.currency, "en", digits), ar: formatMoney(minor, s.currency, "ar", digits),
  });
  const figures: Figure[] = [
    { ...base, id: "store.store_net_sales", metric: "store_net_sales", status: "value",
      value: { kind: "money", minor: String(s.netSalesMinor), currency: s.currency }, display: money(s.netSalesMinor) },
    { ...base, id: "store.store_orders", metric: "store_orders", status: "value", value: { kind: "count", value: String(s.orders) },
      display: { en: formatDecimal(String(s.orders), "en", digits), ar: formatDecimal(String(s.orders), "ar", digits) } },
  ];
  if (s.orders === 0n) {
    figures.push({ ...base, id: "store.store_aov", metric: "store_aov", status: "not_applicable", reason: "No orders" });
  } else {
    const v = { kind: "ratio", numerator: String(s.netSalesMinor), denominator: String(s.orders), unit: "money_minor", currency: s.currency,
      display: roundRatio(s.netSalesMinor, s.orders, 0) } as const;
    figures.push({ ...base, id: "store.store_aov", metric: "store_aov", status: "value", value: v, display: displayRatio(v, digits) });
  }
  const roas = { ...base, id: "store.overall_roas", metric: "overall_roas" as const };
  const sv = adSpend?.status === "value" && adSpend.value?.kind === "money" ? adSpend.value : null;
  if (!sv) {
    figures.push({ ...roas, status: adSpend?.status === "not_applicable" ? "not_applicable" : "not_provided",
      reason: adSpend?.reason ?? "No ad spend figure", rawPayloadIds: adSpend?.rawPayloadIds ?? [] });
  } else if (sv.currency !== s.currency) {
    figures.push({ ...roas, status: "not_applicable", reason: "Store and ads use different currencies", rawPayloadIds: adSpend!.rawPayloadIds });
  } else if (BigInt(sv.minor) === 0n) {
    figures.push({ ...roas, status: "not_applicable", reason: "No spend", rawPayloadIds: adSpend!.rawPayloadIds });
  } else {
    const v = { kind: "ratio", numerator: String(s.netSalesMinor), denominator: sv.minor, unit: "multiple",
      display: roundRatio(s.netSalesMinor, BigInt(sv.minor), 2) } as const;
    figures.push({ ...roas, status: "value", value: v, display: displayRatio(v, digits), rawPayloadIds: adSpend!.rawPayloadIds });
  }
  return figures;
}
