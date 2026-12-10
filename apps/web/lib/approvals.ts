import { formatMoney } from "@glio/reports";
import type { Dict, Lang } from "./i18n";

/** Plain-language description of an approval request and of campaign states, for the UI. */

export interface ApprovalRow {
  id: string;
  kind: string;
  payload: Record<string, unknown> | null;
  target_name: string | null;
  target_id: string | null;
}

export function describeChange(r: ApprovalRow, currency: string | null, lang: Lang, t: Dict): string {
  const name = r.target_name || r.target_id || "?";
  if (r.kind === "campaign.pause") return t.kindPause.replace("{c}", name);
  if (r.kind === "campaign.enable") return t.kindEnable.replace("{c}", name);
  if (r.kind === "campaign.budget") {
    const minor = String(r.payload?.budget_minor ?? "");
    const b = currency && /^\d+$/.test(minor) ? formatMoney(BigInt(minor), currency, lang, "latn") : minor;
    return t.kindBudget.replace("{c}", name).replace("{b}", b);
  }
  if (r.kind === "adgroup.budget") {
    const minor = String(r.payload?.budget_minor ?? "");
    const b = currency && /^\d+$/.test(minor) ? formatMoney(BigInt(minor), currency, lang, "latn") : minor;
    const campaign = String((r.payload?.evidence as { campaign_name?: string } | undefined)?.campaign_name ?? "");
    return t.kindAdgroupBudget.replace("{g}", name).replace("{c}", campaign || "—").replace("{b}", b);
  }
  return r.kind;
}

export interface StateLike { status?: string | null; budgetMinor?: string | null; scheduledBudgetMinor?: string | null }

/** "On · SAR 150.00" */
export function describeState(s: StateLike | null, currency: string | null, lang: Lang, t: Dict): string {
  if (!s) return "—";
  const parts: string[] = [];
  if (s.status === "ENABLE") parts.push(t.statusOn);
  if (s.status === "DISABLE") parts.push(t.statusOff);
  if (s.budgetMinor && currency) parts.push(formatMoney(BigInt(s.budgetMinor), currency, lang, "latn"));
  if (s.scheduledBudgetMinor && currency) parts.push(t.stateScheduled.replace("{b}", formatMoney(BigInt(s.scheduledBudgetMinor), currency, lang, "latn")));
  return parts.join(" · ") || "—";
}

interface EvidenceLike {
  rule?: string; window?: { from: string; to: string }; currency?: string; spend_minor?: string; conversions?: string;
  cpa_minor?: string; client_cpa_minor?: string; current_budget_minor?: string; new_budget_minor?: string; limited_by_guardrail?: boolean;
  roas_x100?: number; break_even_roas_x100?: number; gross_margin_pct?: string; days_at_budget?: number; purchase_value_minor?: string;
  adgroup_id?: string; adgroup_name?: string; average_daily_budget?: boolean;
}

/** 1123 -> "11.23" (ROAS stored x100). */
export const fmtX100 = (v?: number | null) => (v === undefined || v === null || !Number.isFinite(v) ? "" : `${Math.floor(v / 100)}.${String(Math.abs(v) % 100).padStart(2, "0")}`);

/**
 * The reason shown for a request. GLIO suggestions are written here in the
 * reader's language from the stored evidence (numbers from platform data);
 * human proposals show the reason the person typed.
 */
export function describeReason(r: { reason: string | null; payload: Record<string, unknown> | null; requested_by_agent: string | null }, lang: Lang, t: Dict): string | null {
  // Only GLIO's own suggestions carry trusted evidence. A person could put an
  // "evidence" object in a request they file directly; show their text instead.
  if (!isSuggestion(r)) return r.reason;
  const e = r.payload?.evidence as EvidenceLike | undefined;
  if (!e?.rule || !e.currency || !e.window || !e.spend_minor) return r.reason;
  const m = (v?: string) => (v ? formatMoney(BigInt(v), e.currency!, lang, "latn") : "");
  const vars: Record<string, string> = {
    from: e.window.from, to: e.window.to, spend: m(e.spend_minor), conv: e.conversions ?? "0",
    cpa: m(e.cpa_minor), clientCpa: m(e.client_cpa_minor), current: m(e.current_budget_minor), next: m(e.new_budget_minor),
    roas: fmtX100(e.roas_x100), breakEven: fmtX100(e.break_even_roas_x100), margin: (e.gross_margin_pct ?? "").replace(/\.00$/, ""),
    days: String(e.days_at_budget ?? ""), value: m(e.purchase_value_minor),
  };
  const template = {
    pause_no_conversions: t.sgPause, cut_budget_high_cpa: t.sgCut, raise_budget_low_cpa: t.sgRaise,
    cut_budget_low_roas: t.sgCutRoas, raise_budget_high_roas: t.sgRaiseRoas,
  }[e.rule as "pause_no_conversions"];
  if (!template) return r.reason;
  let text = template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
  if (e.adgroup_id) text = `${text} ${t.sgAdgroupNote.replace("{g}", e.adgroup_name ?? e.adgroup_id)}`;
  if (e.adgroup_id && e.average_daily_budget) text = `${text} ${t.sgAverageBudgetNote}`;
  return e.limited_by_guardrail ? `${text} ${t.sgLimited}` : text;
}

export const isSuggestion = (r: { requested_by_agent: string | null }) => Boolean(r.requested_by_agent?.startsWith("glio-"));

export const SKIP_REASONS = [
  "incomplete_data", "open_or_recent_request", "state_unavailable", "not_running", "no_daily_budget", "budget_too_small", "at_guardrail",
  "no_conversions_below_pause_spend", "below_min_spend", "single_converting_campaign", "high_cpa_too_few_conversions",
  "low_cpa_too_few_conversions", "within_range", "no_spend",
  "no_purchase_value", "low_roas_too_few_conversions", "high_roas_too_few_conversions", "roas_within_range", "not_budget_limited",
  "adgroups_unavailable", "several_active_ad_groups", "no_active_ad_group", "adgroup_no_daily_budget", "adgroup_change_scheduled",
] as const;

export interface SkippedCampaign {
  name: string;
  reason: (typeof SKIP_REASONS)[number];
  detail: { currency: string; spendMinor: bigint; conversions: string; cpaPct: number | null; roasX100?: number | null; breakEvenX100?: number } | null;
}

/** Decode the "why not suggested" list from the URL; anything unexpected is dropped. */
export function decodeSkipped(param: string | undefined): SkippedCampaign[] {
  if (!param) return [];
  try {
    const list = JSON.parse(Buffer.from(param, "base64url").toString("utf8"));
    if (!Array.isArray(list)) return [];
    return list.slice(0, 20).flatMap((x): SkippedCampaign[] => {
      if (!Array.isArray(x) || typeof x[0] !== "string" || !(SKIP_REASONS as readonly string[]).includes(x[1])) return [];
      const [, , cur, spend, conv, pct, roas, be] = x;
      const num = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v));
      const detail = typeof cur === "string" && /^[A-Z]{3}$/.test(cur) && typeof spend === "string" && /^\d{1,15}$/.test(spend)
        && typeof conv === "string" && /^\d{1,12}(\.\d{1,4})?$/.test(conv) && num(pct)
        ? {
          currency: cur, spendMinor: BigInt(spend), conversions: conv, cpaPct: pct as number | null,
          ...(typeof be === "number" && Number.isFinite(be) && num(roas) ? { roasX100: roas as number | null, breakEvenX100: be } : {}),
        } : null;
      return [{ name: x[0].slice(0, 80), reason: x[1], detail }];
    });
  } catch {
    return [];
  }
}
