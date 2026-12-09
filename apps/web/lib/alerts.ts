import { formatMoney, roundRatio, trimDecimal } from "@glio/reports";
import { hintFor } from "./errors";
import type { Dict } from "./i18n";
import { riyadhDateTime } from "./sync-status";

/**
 * Wording for daily alerts (ADR-063), shared by the app and the email. Every amount is the stored minor-unit
 * figure, formatted; the only derived number is "x times the daily average", an exact ratio rounded for display.
 */

export type AlertKind = "sync_failing" | "delivery_stopped" | "spend_spike" | "below_break_even" | "store_sync_failing" | "orders_stopped"
  | "store_below_break_even";
/** Display order: refreshes failing first (other figures may be incomplete), then stopped, then money lost, then spikes. */
export const ALERT_KINDS: AlertKind[] = ["sync_failing", "store_sync_failing", "orders_stopped", "delivery_stopped", "store_below_break_even", "below_break_even", "spend_spike"];
/** Kinds shown with the "problem" (red) colour; the rest are "look at this" (amber). */
export const URGENT_ALERT_KINDS: AlertKind[] = ["sync_failing", "store_sync_failing", "orders_stopped"];

export interface AlertLike {
  kind: AlertKind;
  date: string;
  details: Record<string, unknown> | null;
}

export function alertTitle(kind: AlertKind, t: Dict): string {
  return {
    sync_failing: t.alertTitleSyncFailing, delivery_stopped: t.alertTitleStopped, spend_spike: t.alertTitleSpike,
    below_break_even: t.alertTitleBelowBreakEven, store_below_break_even: t.alertTitleStoreBelowBreakEven,
    store_sync_failing: t.alertTitleStoreSyncFailing, orders_stopped: t.alertTitleOrdersStopped,
  }[kind];
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** One sentence about the alert. `day` formats a "YYYY-MM-DD" day (the person's calendar in the app; plain in emails). */
export function alertLine(a: AlertLike, lang: "ar" | "en", t: Dict, day: (d: string) => string = (d) => d, dt: (iso: string) => string = riyadhDateTime): string {
  const d = a.details ?? {};
  const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? "");
  let line: string;
  if (a.kind === "sync_failing") {
    const last = str(d.last_succeeded_at);
    line = fill(t.alertSyncFailingLine, { code: str(d.error_code) ?? "UNKNOWN", when: last ? dt(last) : t.alertNever });
    const hint = hintFor(str(d.error_code), lang);
    if (hint) line += ` ${hint}`;
  } else if (a.kind === "store_sync_failing") {
    const last = str(d.last_synced_at);
    const code = str(d.error_code);
    const when = last ? dt(last) : t.alertNever;
    line = code ? fill(t.alertStoreSyncFailingLine, { code, when }) : fill(t.alertStoreStaleLine, { when });
    const hint = hintFor(code ?? (d.needs_reauth === true ? "ZID_UNAUTHORIZED" : null), lang);
    if (hint) line += ` ${hint}`;
  } else if (a.kind === "orders_stopped") {
    line = fill(t.alertOrdersStoppedLine, { day: day(a.date), n: String(d.prior_orders ?? "") });
    const cancelled = Number(d.cancelled_orders ?? 0);
    if (cancelled > 0) line += ` ${fill(t.alertOrdersCancelled, { n: String(cancelled) })}`;
  } else {
    const currency = str(d.currency) ?? "";
    const money = (v: unknown) => (str(v) && currency ? formatMoney(BigInt(str(v)!), currency, lang, "latn") : "—");
    if (a.kind === "below_break_even" || a.kind === "store_below_break_even") {
      // ROAS and break-even (100 / margin%) are exact ratios rounded for display; the figures are the stored sums.
      const spend = BigInt(str(d.spend_minor) ?? "0");
      const value = BigInt(str(d.value_minor) ?? "0");
      const margin = str(d.gross_margin_pct) ?? "";
      const bp = /^\d+(\.\d{1,2})?$/.test(margin) ? BigInt(Math.round(Number(margin) * 100)) : 0n;
      line = fill(a.kind === "store_below_break_even" ? t.alertStoreBelowBreakEvenLine : t.alertBelowBreakEvenLine, {
        n: String(d.days ?? 3), day: day(a.date), roas: spend > 0n ? roundRatio(value, spend, 2) : "—",
        be: bp > 0n ? roundRatio(10_000n, bp, 2) : "—", margin: margin ? trimDecimal(margin) : "—",
        value: money(d.value_minor), spend: money(d.spend_minor),
      });
    } else if (a.kind === "delivery_stopped") {
      line = fill(t.alertStoppedLine, { day: day(a.date), total: money(d.prior_total_minor), n: String(d.spent_days ?? "") });
    } else {
      const spend = BigInt(str(d.spend_minor) ?? "0");
      const total = BigInt(str(d.prior_total_minor) ?? "0");
      const times = total > 0n ? roundRatio(spend * 7n, total, 1) : "—";
      line = fill(t.alertSpikeLine, { day: day(a.date), spend: money(d.spend_minor), x: times, total: money(d.prior_total_minor) });
    }
  }
  const since = str(d.since);
  return since ? `${line} ${fill(t.alertSince, { date: day(since) })}` : line;
}

/** The newest alert per ad account (or store) and kind (a continuing alert appears once, with its latest day). */
export function latestAlerts<T extends AlertLike & { ad_account_id: string | null; store_connection_id?: string | null }>(rows: T[]): T[] {
  const best = new Map<string, T>();
  for (const r of rows) {
    const k = `${r.ad_account_id ?? r.store_connection_id}:${r.kind}`;
    const cur = best.get(k);
    if (!cur || r.date > cur.date) best.set(k, r);
  }
  return [...best.values()].sort((a, b) => ALERT_KINDS.indexOf(a.kind) - ALERT_KINDS.indexOf(b.kind) || (a.date < b.date ? 1 : -1));
}
