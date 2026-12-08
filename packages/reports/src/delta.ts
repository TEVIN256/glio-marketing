import { type Figure, type MetricId } from "./figures.ts";
import { roundRatio } from "./format.ts";

/**
 * Period-over-period change for the dashboard tiles, report slides and report emails, computed exactly from the
 * figures' stored values (bigint rationals, rounded only for display).
 */

type Rational = { n: bigint; d: bigint };

function decimalToRational(text: string): Rational {
  const [whole = "0", frac = ""] = text.split(".");
  return { n: BigInt((whole.startsWith("-") ? "-" : "") + whole.replace("-", "") + frac), d: 10n ** BigInt(frac.length) };
}

export function figureRational(f: Figure | undefined): Rational | null {
  if (!f || f.status !== "value" || !f.value) return null;
  const v = f.value;
  if (v.kind === "money") return { n: BigInt(v.minor), d: 1n };
  if (v.kind === "count") return { n: BigInt(v.value), d: 1n };
  if (v.kind === "decimal") return decimalToRational(v.value);
  return { n: BigInt(v.numerator), d: BigInt(v.denominator) };
}

export type Direction = "up" | "down" | "flat";
/** Whether "up" is good for the advertiser; spend is neither. */
export const UP_IS_GOOD: Record<MetricId, boolean | null> = {
  spend: null, impressions: true, clicks: true, conversions: true, purchase_value: true, ctr: true, cpc: false, cpa: false, roas: true,
  store_net_sales: true, store_orders: true, store_aov: true, overall_roas: true,
};

export interface Delta {
  /** Absolute change in percent, one decimal, e.g. "12.4". */
  percent: string;
  direction: Direction;
  /** good / bad for the advertiser, or neutral (spend, or no change). */
  tone: "good" | "bad" | "neutral";
}

/** Change from `prev` to `cur` in percent, or null when either is missing or prev is zero. */
export function figureDelta(cur: Figure | undefined, prev: Figure | undefined): Delta | null {
  const a = figureRational(cur);
  const b = figureRational(prev);
  if (!a || !b || b.n === 0n || !cur) return null;
  // (a - b) / b = (a.n*b.d - b.n*a.d) / (b.n*a.d)
  const num = a.n * b.d - b.n * a.d;
  const den = b.n * a.d;
  const pct = roundRatio(num * 100n, den, 1);
  const abs = pct.replace("-", "");
  const direction: Direction = abs === "0.0" ? "flat" : pct.startsWith("-") ? "down" : "up";
  const good = UP_IS_GOOD[cur.metric];
  const tone = direction === "flat" || good === null ? "neutral" : (direction === "up") === good ? "good" : "bad";
  return { percent: abs, direction, tone };
}

