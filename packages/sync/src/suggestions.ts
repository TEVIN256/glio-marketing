import { addDays, minorToDecimalString, minorUnitDigits } from "@glio/core";
import type { AdGroupState } from "@glio/connectors";
import { type ExecutorDeps, campaignAccess } from "./approvals.ts";
import { clientValueSources } from "./value-sources.ts";

/**
 * GLIO suggestions (rules v1). Reads each client's stored daily campaign
 * metrics and PROPOSES changes as approval requests from the agent
 * "glio-rules/v1". It never executes anything: every suggestion waits for an
 * owner or manager on the Approvals screen, and runs through the same executor
 * and guardrails as a human proposal.
 *
 * Every number in a suggestion comes from stored platform data (metric_daily)
 * or the campaign's current state read from the platform, and is kept in
 * payload.evidence so the reason can be shown (and checked) in any language.
 * All comparisons use exact integer arithmetic.
 */

export const RULES_AGENT = "glio-rules/v1";
/** ROAS rules (ADR-044), used for clients with a gross margin set. */
export const ROAS_RULES_AGENT = "glio-rules/v2";
/** Raise only when ROAS is at least this many times break-even ROAS. */
export const RAISE_ROAS_MULTIPLE = 2;
/** "Budget-limited": spent at least this % of the current daily budget ... */
export const BUDGET_LIMITED_PCT = 90;
/** ... on at least this many of the 7 days. */
export const BUDGET_LIMITED_MIN_DAYS = 5;
export const LOOKBACK_DAYS = 7;
/** Don't suggest again for a campaign within this many days of a decision on a suggestion for it. */
export const COOLDOWN_DAYS = 7;
export const SUGGESTION_TTL_HOURS = 72;

export interface RuleSettings {
  /** Minimum spend in the window, in major units of the account currency, before judging a campaign. */
  minSpendMajor: number;
  /** "No conversions": pause after this much spend with zero conversions. */
  pauseMinSpendMajor: number;
  /** High CPA: campaign CPA >= this x client CPA (as a percentage, 150 = 1.5x). */
  highCpaPct: number;
  /** Winner: campaign CPA <= this x client CPA (70 = 0.7x). */
  lowCpaPct: number;
  minConversionsForCut: number;
  minConversionsForRaise: number;
  /** Budget step for cut/raise, percent of the current daily budget. */
  stepPct: number;
}

export const DEFAULT_RULES: RuleSettings = {
  minSpendMajor: 100,
  pauseMinSpendMajor: 300,
  highCpaPct: 150,
  lowCpaPct: 70,
  minConversionsForCut: 3,
  minConversionsForRaise: 10,
  stepPct: 20,
};

export type RuleId = "pause_no_conversions" | "cut_budget_high_cpa" | "raise_budget_low_cpa" | "cut_budget_low_roas" | "raise_budget_high_roas";

export interface Evidence {
  rule: RuleId;
  version: 1 | 2;
  window: { from: string; to: string };
  currency: string;
  spend_minor: string;
  conversions: string; // decimal text, exact
  cpa_minor?: string; // rounded to a whole minor unit, display only
  client_cpa_minor?: string;
  current_budget_minor?: string;
  new_budget_minor?: string;
  limited_by_guardrail?: boolean;
  /** ROAS rules (version 2): purchase value, ROAS and break-even ROAS x100 (exact ratios rounded for display). */
  purchase_value_minor?: string;
  roas_x100?: number;
  break_even_roas_x100?: number;
  gross_margin_pct?: string;
  days_at_budget?: number;
  /** Budget held by the campaign's only active ad group (ADR-045): scheduled from the next day. */
  adgroup_id?: string;
  adgroup_name?: string;
  average_daily_budget?: boolean;
  campaign_name?: string;
  scheduled?: boolean;
  thresholds: Record<string, number>;
}

export interface SuggestionOutcome {
  clientId: string;
  /** Suggestions are switched off for this client (suggestion_settings.enabled = false). */
  disabled?: boolean;
  created: Array<{ id: string; rule: RuleId; campaignId: string }>;
  skipped: Array<{ campaignId: string; name?: string | null; reason: string; detail?: SkipDetail }>;
}

/** The numbers a campaign was judged on (7-day window), shown next to "why no suggestion". */
export interface SkipDetail {
  currency: string;
  spendMinor: string;
  conversions: string;
  /** Campaign cost per conversion as a percentage of the client's (100 = same); null without conversions. */
  cpaPct: number | null;
  /** ROAS rules only: the campaign's ROAS x100 (null without full purchase value), and break-even x100. */
  roasX100?: number | null;
  breakEvenX100?: number;
}

const SCALE = 10_000n; // conversions are numeric(…,4): handled as integers x 10^4

const unscale = (v: bigint) => {
  const s = `${v / SCALE}.${(v % SCALE).toString().padStart(4, "0")}`;
  return s.replace(/0+$/, "").replace(/\.$/, "");
};
const scaled = (text: string | null): bigint => {
  if (text === null) return 0n;
  const [w = "0", f = ""] = text.split(".");
  return BigInt(w + f.padEnd(4, "0").slice(0, 4));
};
/** Minor units in one major unit (SAR 1 = 100 halalas). */
const unit = (currency: string) => 10n ** BigInt(minorUnitDigits(currency));
/** Round down to whole major units (budgets like SAR 120.00, not 119.47). */
const roundDownToMajor = (minor: bigint, currency: string) => (minor / unit(currency)) * unit(currency);
const divRound = (n: bigint, d: bigint) => (n * 2n + d) / (2n * d);

const x100 = (v?: number) => (v === undefined ? "" : `${Math.floor(v / 100)}.${String(v % 100).padStart(2, "0")}`);

function englishReason(e: Evidence): string {
  const base = englishReasonCore(e);
  if (!e.adgroup_id) return base;
  const avg = e.average_daily_budget ? " (an average daily budget: TikTok may spend up to 125% of it on a day)" : "";
  return `${base.replace(/\.$/, "")} for ad group ${e.adgroup_name ?? e.adgroup_id}${avg}, from 00:00 tomorrow.`;
}

function englishReasonCore(e: Evidence): string {
  const m = (v?: string) => (v === undefined ? "" : `${e.currency} ${minorToDecimalString(BigInt(v), e.currency)}`);
  const w = `${e.window.from} to ${e.window.to}`;
  if (e.rule === "cut_budget_low_roas") {
    return `ROAS ${x100(e.roas_x100)} is below break-even ${x100(e.break_even_roas_x100)} (gross margin ${e.gross_margin_pct}%, ${w}); lower the daily budget from ${m(e.current_budget_minor)} to ${m(e.new_budget_minor)}.`;
  }
  if (e.rule === "raise_budget_high_roas") {
    return `ROAS ${x100(e.roas_x100)} vs break-even ${x100(e.break_even_roas_x100)} (${w}), and it spent its full daily budget on ${e.days_at_budget} of 7 days; raise the daily budget from ${m(e.current_budget_minor)} to ${m(e.new_budget_minor)}.`;
  }
  if (e.rule === "pause_no_conversions") return `Spent ${m(e.spend_minor)} from ${w} with no conversions.`;
  if (e.rule === "cut_budget_high_cpa") {
    return `Cost per conversion ${m(e.cpa_minor)} vs the client's ${m(e.client_cpa_minor)} (${w}); lower the daily budget from ${m(e.current_budget_minor)} to ${m(e.new_budget_minor)}.`;
  }
  return `Cost per conversion ${m(e.cpa_minor)} vs the client's ${m(e.client_cpa_minor)} (${w}); raise the daily budget from ${m(e.current_budget_minor)} to ${m(e.new_budget_minor)}.`;
}

interface CampaignStats {
  adAccountId: string;
  campaignId: string;
  name: string | null;
  currency: string;
  spend: bigint;
  conv: bigint; // x 10^4
  /** Purchase value over the window from the client's value sources; null if any day lacks it. */
  value: bigint | null;
}

/**
 * Generate suggestions for one client from the last LOOKBACK_DAYS complete days
 * ending `yesterday`. Returns what was created and why other campaigns were skipped.
 */
export async function suggestForClient(
  deps: ExecutorDeps,
  args: { clientId: string; yesterday: string; settings?: RuleSettings },
): Promise<SuggestionOutcome> {
  let s = args.settings ?? DEFAULT_RULES;
  if (!args.settings) {
    const loaded = await loadClientRules(deps.db, args.clientId);
    if (loaded === "disabled") return { clientId: args.clientId, created: [], skipped: [], disabled: true };
    s = loaded;
  }
  const window = { from: addDays(args.yesterday, -(LOOKBACK_DAYS - 1)), to: args.yesterday };
  const out: SuggestionOutcome = { clientId: args.clientId, created: [], skipped: [] };

  const [client] = await deps.db.query("select id, workspace_id from public.clients where id = $1", [args.clientId]);
  if (!client) return out;

  // ROAS rules when the client has a gross margin (break-even ROAS = 100 / margin%), else cost-per-conversion rules.
  const [econ] = await deps.db.query("select gross_margin_pct::text as m from public.client_economics where client_id = $1", [args.clientId]);
  const marginBp = econ?.m ? Math.round(Number(econ.m) * 100) : null; // 40.00% -> 4000
  const roasMode = marginBp !== null && marginBp > 0 && marginBp <= 10_000;
  const sources = await clientValueSources(deps.db, args.clientId);

  // Per-campaign totals; a campaign with any day missing spend or conversions is not judged (no guessing).
  const rows = await deps.db.query(
    `select m.ad_account_id, m.entity_id, max(m.entity_name) as name, m.currency, count(*)::int as n,
            count(m.spend_minor)::int as n_spend, coalesce(sum(m.spend_minor), 0)::text as spend,
            count(m.conversions)::int as n_conv, coalesce(sum(m.conversions), 0)::text as conv,
            count(m.purchase_value_minor)::int as n_web, coalesce(sum(m.purchase_value_minor), 0)::text as web,
            count(m.app_purchase_value_minor)::int as n_app, coalesce(sum(m.app_purchase_value_minor), 0)::text as app,
            count(m.shop_revenue_minor)::int as n_shop, coalesce(sum(m.shop_revenue_minor), 0)::text as shop
     from public.metric_daily m
     join public.ad_accounts a on a.id = m.ad_account_id and a.status = 'active' and a.platform = 'tiktok' -- the only platform with an executor
     where m.client_id = $1 and m.level = 'campaign' and m.date between $2 and $3
     group by m.ad_account_id, m.entity_id, m.currency`,
    [args.clientId, window.from, window.to],
  );
  const stats: CampaignStats[] = [];
  for (const r of rows) {
    if (r.n_spend < r.n || r.n_conv < r.n) {
      out.skipped.push({ campaignId: r.entity_id, name: r.name, reason: "incomplete_data" });
      continue;
    }
    const parts = sources.map((src) => src === "app" ? [r.n_app, r.app] : src === "shop" ? [r.n_shop, r.shop] : [r.n_web, r.web]);
    const value = parts.every(([n]) => n === r.n) ? parts.reduce((a, [, v]) => a + BigInt(v), 0n) : null;
    stats.push({ adAccountId: r.ad_account_id, campaignId: r.entity_id, name: r.name, currency: r.currency, spend: BigInt(r.spend), conv: scaled(r.conv), value });
  }

  // Campaigns with an open request, or a recent decision on a suggestion: leave them alone.
  const busy = new Set(
    (await deps.db.query(
      `select ad_account_id, coalesce(payload ->> 'campaign_id', target_id) as campaign_id from public.approval_requests
       where client_id = $1 and (
         status in ('pending', 'approved', 'executing')
         or (requested_by_agent is not null and coalesce(executed_at, decided_at, created_at) > now() - ($2 || ' days')::interval)
       )`,
      [args.clientId, String(COOLDOWN_DAYS)],
    )).map((r) => `${r.ad_account_id}:${r.campaign_id}`), // ad-group requests count for their campaign
  );
  const [guard] = await deps.db.query(
    "select max_daily_budget_minor::text as max, max_budget_increase_pct as pct from public.client_guardrails where client_id = $1",
    [args.clientId],
  );
  const maxIncreasePct = BigInt(guard?.pct ?? 50);
  const maxDaily = guard?.max ? BigInt(guard.max) : null;

  for (const currency of new Set(stats.map((c) => c.currency))) {
    const group = stats.filter((c) => c.currency === currency);
    const totalSpend = group.reduce((a, c) => a + c.spend, 0n);
    const totalConv = group.reduce((a, c) => a + c.conv, 0n);
    const minSpend = BigInt(s.minSpendMajor) * unit(currency);
    const pauseMin = BigInt(s.pauseMinSpendMajor) * unit(currency);
    // CPA comparisons need at least two campaigns with conversions, else "the client's CPA" is just this campaign's.
    const withConv = group.filter((c) => c.conv > 0n).length;
    const clientCpa = totalConv > 0n ? divRound(totalSpend * SCALE, totalConv) : null;

    for (const c of group) {
      const key = `${c.adAccountId}:${c.campaignId}`;
      const detail: SkipDetail = {
        currency, spendMinor: String(c.spend), conversions: unscale(c.conv),
        // (c.spend/c.conv) / (totalSpend/totalConv) x 100, rounded.
        cpaPct: c.conv > 0n && totalConv > 0n && totalSpend > 0n ? Number(divRound(c.spend * totalConv * 100n, totalSpend * c.conv)) : null,
        ...(roasMode ? {
          roasX100: c.value !== null && c.spend > 0n ? Number(divRound(c.value * 100n, c.spend)) : null,
          breakEvenX100: Number(divRound(1_000_000n, BigInt(marginBp!))),
        } : {}),
      };
      const skip = (reason: string) => out.skipped.push({ campaignId: c.campaignId, name: c.name, reason, detail });
      if (busy.has(key)) { skip("open_or_recent_request"); continue; }

      let rule: RuleId | null = null;
      if (c.conv === 0n && c.spend >= pauseMin) rule = "pause_no_conversions";
      else if (roasMode) {
        // value/spend vs 100/margin, cross-multiplied: below break-even <=> value*marginBp < 10000*spend.
        if (c.spend > 0n && c.conv > 0n && c.spend >= minSpend && c.value !== null) {
          const lhs = c.value * BigInt(marginBp!);
          const be = 10_000n * c.spend;
          if (lhs < be && c.conv >= BigInt(s.minConversionsForCut) * SCALE) rule = "cut_budget_low_roas";
          else if (lhs >= BigInt(RAISE_ROAS_MULTIPLE) * be && c.conv >= BigInt(s.minConversionsForRaise) * SCALE) rule = "raise_budget_high_roas";
        }
      } else if (withConv >= 2 && totalConv > 0n && c.spend >= minSpend && c.conv > 0n) {
        // c.spend/c.conv  vs  pct/100 * totalSpend/totalConv, cross-multiplied (all positive).
        const lhs = c.spend * totalConv * 100n;
        if (c.conv >= BigInt(s.minConversionsForCut) * SCALE && lhs >= BigInt(s.highCpaPct) * totalSpend * c.conv) rule = "cut_budget_high_cpa";
        else if (c.conv >= BigInt(s.minConversionsForRaise) * SCALE && lhs <= BigInt(s.lowCpaPct) * totalSpend * c.conv) rule = "raise_budget_low_cpa";
      }
      if (!rule) {
        // Say why, with the numbers, so the thresholds can be checked against real campaigns.
        const ratio = detail.cpaPct;
        if (c.spend === 0n) skip("no_spend");
        else if (c.conv === 0n) skip("no_conversions_below_pause_spend");
        else if (c.spend < minSpend) skip("below_min_spend");
        else if (roasMode) {
          const lhs = c.value === null ? null : c.value * BigInt(marginBp!);
          const be = 10_000n * c.spend;
          if (lhs === null) skip("no_purchase_value");
          else if (lhs < be) skip("low_roas_too_few_conversions");
          else if (lhs >= BigInt(RAISE_ROAS_MULTIPLE) * be) skip("high_roas_too_few_conversions");
          else skip("roas_within_range");
        }
        else if (withConv < 2) skip("single_converting_campaign");
        else if (ratio !== null && ratio >= s.highCpaPct) skip("high_cpa_too_few_conversions");
        else if (ratio !== null && ratio <= s.lowCpaPct) skip("low_cpa_too_few_conversions");
        else skip("within_range");
        continue;
      }

      // Current state from the platform (or the demo account's last known state).
      let state;
      let access: Awaited<ReturnType<typeof campaignAccess>>;
      try {
        access = await campaignAccess(deps, c.adAccountId, c.campaignId);
        state = await access.writer.getCampaign(access.target);
      } catch {
        skip("state_unavailable");
        continue;
      }
      if (state.status !== "ENABLE") { skip("not_running"); continue; }

      const isRoas = rule === "cut_budget_low_roas" || rule === "raise_budget_high_roas";
      const evidence: Evidence = {
        rule, version: isRoas ? 2 : 1, window, currency, spend_minor: String(c.spend), conversions: unscale(c.conv),
        thresholds: rule === "pause_no_conversions"
          ? { min_spend_major: s.pauseMinSpendMajor }
          : rule === "cut_budget_high_cpa"
            ? { high_cpa_pct: s.highCpaPct, min_conversions: s.minConversionsForCut, step_pct: s.stepPct }
            : rule === "raise_budget_low_cpa"
              ? { low_cpa_pct: s.lowCpaPct, min_conversions: s.minConversionsForRaise, step_pct: s.stepPct, max_increase_pct: Number(maxIncreasePct) }
              : rule === "cut_budget_low_roas"
                ? { min_conversions: s.minConversionsForCut, step_pct: s.stepPct }
                : { raise_roas_multiple: RAISE_ROAS_MULTIPLE, budget_limited_pct: BUDGET_LIMITED_PCT, budget_limited_min_days: BUDGET_LIMITED_MIN_DAYS,
                    min_conversions: s.minConversionsForRaise, step_pct: s.stepPct, max_increase_pct: Number(maxIncreasePct) },
      };
      if (isRoas) {
        evidence.purchase_value_minor = String(c.value);
        evidence.roas_x100 = detail.roasX100 ?? undefined;
        evidence.break_even_roas_x100 = detail.breakEvenX100;
        evidence.gross_margin_pct = econ!.m;
      }
      let kind = "campaign.pause";
      const payload: Record<string, unknown> = {};

      if (rule !== "pause_no_conversions") {
        // The daily budget is on the campaign, or (campaign without a budget) on its only active ad group (ADR-045).
        let adgroup: AdGroupState | null = null;
        if (state.budgetMinor === null) {
          if (!access.writer.getAdGroups) { skip("no_daily_budget"); continue; }
          let groups: AdGroupState[];
          try {
            groups = await access.writer.getAdGroups(access.target);
          } catch {
            skip("adgroups_unavailable");
            continue;
          }
          const active = groups.filter((g) => g.status === "ENABLE");
          if (active.length > 1) { skip("several_active_ad_groups"); continue; }
          if (active.length === 0) { skip("no_active_ad_group"); continue; }
          if (active[0]!.budgetMinor === null) { skip("adgroup_no_daily_budget"); continue; }
          // A change already scheduled for tomorrow (in Ads Manager or by GLIO) wins; suggest again once it applies.
          if (active[0]!.scheduledBudgetMinor !== null && active[0]!.scheduledBudgetMinor !== active[0]!.budgetMinor) { skip("adgroup_change_scheduled"); continue; }
          adgroup = active[0]!;
        }
        const current = BigInt(adgroup ? adgroup.budgetMinor! : state.budgetMinor!);
        let next: bigint;
        if (rule === "raise_budget_high_roas") {
          // Only when the budget is what holds it back: spent >= 90% of today's daily budget on >= 5 of the 7 days.
          const days = await deps.db.query(
            `select spend_minor::text as s from public.metric_daily
             where ad_account_id = $1 and level = 'campaign' and entity_id = $2 and date between $3 and $4`,
            [c.adAccountId, c.campaignId, window.from, window.to],
          );
          const atBudget = days.filter((d) => d.s !== null && BigInt(d.s) * 100n >= current * BigInt(BUDGET_LIMITED_PCT)).length;
          if (atBudget < BUDGET_LIMITED_MIN_DAYS) { skip("not_budget_limited"); continue; }
          evidence.days_at_budget = atBudget;
        }
        if (rule === "cut_budget_high_cpa" || rule === "cut_budget_low_roas") {
          next = roundDownToMajor((current * BigInt(100 - s.stepPct)) / 100n, currency);
          if (next <= 0n || next >= current) { skip("budget_too_small"); continue; }
        } else {
          const step = BigInt(Math.min(s.stepPct, Number(maxIncreasePct)));
          next = roundDownToMajor((current * (100n + step)) / 100n, currency);
          if (maxDaily !== null && next > maxDaily) { next = maxDaily; evidence.limited_by_guardrail = true; }
          if (step < BigInt(s.stepPct)) evidence.limited_by_guardrail = true;
          if (next <= current) { skip("at_guardrail"); continue; }
        }
        kind = adgroup ? "adgroup.budget" : "campaign.budget";
        payload.budget_minor = String(next);
        if (adgroup) {
          payload.campaign_id = c.campaignId;
          evidence.adgroup_id = adgroup.adgroupId;
          evidence.adgroup_name = adgroup.name ?? undefined;
          evidence.campaign_name = c.name ?? state.name ?? undefined;
          evidence.scheduled = true;
          if (adgroup.budgetMode === "BUDGET_MODE_DYNAMIC_DAILY_BUDGET") evidence.average_daily_budget = true;
        }
        evidence.current_budget_minor = String(current);
        evidence.new_budget_minor = String(next);
        evidence.cpa_minor = String(divRound(c.spend * SCALE, c.conv));
        if (!isRoas) evidence.client_cpa_minor = String(clientCpa);
      }
      payload.evidence = evidence;

      const [created] = await deps.db.query(
        `insert into public.approval_requests
           (workspace_id, client_id, kind, payload, requested_by_agent, ad_account_id, target_type, target_id, target_name, reason, expires_at)
         values ($1, $2, $3, $4, $5, $6, $11, $7, $8, $9, now() + ($10 || ' hours')::interval) returning id`,
        [client.workspace_id, client.id, kind, JSON.stringify(payload), isRoas ? ROAS_RULES_AGENT : RULES_AGENT, c.adAccountId,
          kind === "adgroup.budget" ? evidence.adgroup_id : c.campaignId,
          kind === "adgroup.budget" ? (evidence.adgroup_name ?? evidence.adgroup_id) : (c.name ?? state.name),
          englishReason(evidence), String(SUGGESTION_TTL_HOURS), kind === "adgroup.budget" ? "adgroup" : "campaign"],
      );
      await deps.db.query(
        `insert into public.audit_log (workspace_id, actor_kind, actor_label, action, entity_type, entity_id, metadata)
         values ($1, 'agent', $2, 'approval.suggested', 'approval_request', $3, $4)`,
        [client.workspace_id, isRoas ? ROAS_RULES_AGENT : RULES_AGENT, created!.id, JSON.stringify({ rule, client_id: client.id, target_id: c.campaignId })],
      );
      busy.add(key);
      out.created.push({ id: created!.id, rule, campaignId: c.campaignId });
    }
  }
  return out;
}

/** The client's own thresholds (suggestion_settings), or the defaults when it has none. */
export async function loadClientRules(db: ExecutorDeps["db"], clientId: string): Promise<RuleSettings | "disabled"> {
  const [r] = await db.query(
    `select enabled, pause_min_spend_major, high_cpa_pct, low_cpa_pct, min_conversions_for_cut, min_conversions_for_raise, step_pct
     from public.suggestion_settings where client_id = $1`,
    [clientId],
  );
  if (!r) return DEFAULT_RULES;
  if (!r.enabled) return "disabled";
  return {
    ...DEFAULT_RULES,
    pauseMinSpendMajor: Number(r.pause_min_spend_major),
    highCpaPct: Number(r.high_cpa_pct),
    lowCpaPct: Number(r.low_cpa_pct),
    minConversionsForCut: Number(r.min_conversions_for_cut),
    minConversionsForRaise: Number(r.min_conversions_for_raise),
    stepPct: Number(r.step_pct),
  };
}

/** Run the rules for several clients; one client's failure doesn't stop the others. */
export async function suggestForClients(
  deps: ExecutorDeps,
  args: { clientIds: string[]; yesterday: string; settings?: RuleSettings },
): Promise<Array<SuggestionOutcome & { error?: string }>> {
  const results: Array<SuggestionOutcome & { error?: string }> = [];
  for (const clientId of args.clientIds) {
    try {
      results.push(await suggestForClient(deps, { clientId, yesterday: args.yesterday, settings: args.settings }));
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      results.push({ clientId, created: [], skipped: [], error: typeof code === "string" ? code.slice(0, 40) : "UNKNOWN" });
    }
  }
  return results;
}
