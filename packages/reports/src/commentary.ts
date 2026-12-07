import { sha256OfJson } from "@glio/core";
import { type Figure, METRIC_LABELS, type MetricId, type ReportModel, SCOPE_LABELS } from "./figures.ts";
import { allowedNumbers, validateText } from "./validate.ts";

/**
 * AI commentary: a short narrative of the period in Arabic and English.
 *
 * The model receives ONLY the JSON built by `commentaryInput` (period,
 * channels, figures with their display text; since ADR-054 also the top
 * campaigns by rank and channel, and store figures). No raw payloads, no
 * credentials, no client, store or campaign names. It must not calculate; every number it writes
 * is checked against its input. On failure: one retry with a stricter
 * instruction, then a deterministic template. Every attempt is recorded.
 */

export const PROMPT_VERSION = "commentary-v2";

export const SYSTEM_PROMPT = `You write the short narrative summary for an advertising performance report prepared by a marketing agency in Saudi Arabia for its client.

You receive a JSON object with the reporting period, the channels and a list of figures. Each figure has an id, labels, a status, and (when status is "value") its display text in English (display_en) and Arabic (display_ar).

Rules:
- Use only numbers that appear in the figures' display text, copied exactly as written (same digits, decimals and separators), or dates from the period. Write the Arabic text with display_ar and the English text with display_en.
- Never calculate, estimate, round, compare or derive any number yourself: no percentages of change, no totals, no averages that are not already a figure.
- Never write numbers as words (for example "three", "half", "ثلاثة", "نصف"). Avoid phrases like "one of" or "واحدة من".
- If a figure's status is not "value", you may say it is not available; do not guess it.
- If a channel's reconciliation is "drift", say that its numbers are being checked against the platform.
- The input may include "campaigns": the highest-spending campaigns in order ("rank" 1 = highest spend; "count" campaigns spent in the period), each with its channel and figures like the channels'. You do not have their names: describe them by rank and channel (for example "the top TikTok campaign", "the second-highest-spending campaign"). Mention at most two campaigns.
- The input may include "store": what the client's own online store sold in the period (net sales, orders, average order value) and overall return on ad spend = store net sales divided by all ad spend. Unlike the platforms' return on ad spend, it does not depend on what the platforms credit to themselves; you may say so in a few words.
- Arabic: Modern Standard Arabic, clear and professional, written for a business owner. English: the same content, natural business English.
- 3 to 6 sentences in each language. No headings, no lists, no emojis.

Return JSON with two fields: "arabic" and "english".`;

const STRICT_ADDENDUM = (violations: string[]) => `

Your previous answer was rejected because it contained: ${violations.join("; ")}.
Rewrite it. Use ONLY numbers copied character-for-character from display_ar / display_en, or none at all. Do not write any other number, and no number words.`;

export interface CommentaryModel {
  /** e.g. "claude-opus-5-5". */
  readonly name: string;
  generate(req: { system: string; user: string }): Promise<{ ar: string; en: string }>;
}

export interface CommentaryAttempt {
  attempt: number;
  kind: "llm" | "llm_strict" | "template";
  ok: boolean;
  violations: string[];
  error: string | null;
  output: { ar: string; en: string } | null;
}

export interface CommentaryResult {
  input: Record<string, unknown>;
  inputSha256: string;
  promptVersion: string;
  systemPromptSha256: string;
  model: string | null;
  source: "llm" | "template";
  ar: string;
  en: string;
  attempts: CommentaryAttempt[];
}

/** Metrics of a campaign the model sees (the columns of the Top Campaigns slide). */
const CAMPAIGN_METRICS: MetricId[] = ["spend", "purchase_value", "roas", "conversions", "cpa"];

const inputFigure = (f: Figure) => ({
  id: f.id,
  metric: f.metric,
  label_en: METRIC_LABELS[f.metric].en,
  label_ar: METRIC_LABELS[f.metric].ar,
  status: f.status,
  ...(f.display ? { display_en: f.display.en, display_ar: f.display.ar } : { reason: f.reason }),
});

/**
 * A campaign name as the template quotes it (written by the advertiser): control and bidi characters removed,
 * spaces collapsed, at most 80 characters. Null when nothing is left. Never sent to the model (COMPLIANCE.md).
 */
export function campaignNameForModel(name: string | null): string | null {
  // \p{C}: control, format (incl. bidi controls) and unassigned characters.
  const clean = (name ?? "").replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return clean || null;
}

/**
 * Campaign names the TEMPLATE may quote, blanked out before its numbers are checked: a name may contain digits
 * ("11.11 Sale") that are not figures. Only names with at least 3 letters and 4 characters, matched exactly, so a
 * name like "1" or "11.11" can never make a stray number pass. Model output is checked without this: the model
 * never receives names, so a name in its text would be invented.
 */
export function namesToScrub(report: ReportModel): string[] {
  return (report.campaigns?.top ?? [])
    .map((c) => campaignNameForModel(c.name))
    .filter((n): n is string => n !== null && n.length >= 4 && (n.match(/\p{L}/gu)?.length ?? 0) >= 3)
    .sort((a, b) => b.length - a.length);
}

/** The text with the given names blanked out (longest first). */
export function scrubNames(text: string, names: string[]): string {
  return names.reduce((t, n) => t.split(n).join(" "), text);
}

/** The ONLY data the model sees. */
export function commentaryInput(report: ReportModel): Record<string, unknown> {
  return {
    period: report.period,
    channels: report.channels.map((c) => ({
      id: c.scope,
      name_en: SCOPE_LABELS[c.scope]?.en ?? c.scope,
      name_ar: SCOPE_LABELS[c.scope]?.ar ?? c.scope,
      reconciliation: c.reconciliation,
    })),
    figures: report.figures.map((f) => ({ ...inputFigure(f), channel: f.scope })),
    ...(report.campaigns ? {
      campaigns: {
        count: report.campaigns.count,
        top: report.campaigns.top.map((c, i) => ({
          rank: i + 1,
          channel: c.platform,
          // Figure ids by rank: the platform's campaign id isn't needed (and isn't sent).
          figures: c.figures.filter((f) => CAMPAIGN_METRICS.includes(f.metric)).map((f) => ({ ...inputFigure(f), id: `campaign_${i + 1}.${f.metric}` })),
        })),
      },
    } : {}),
    ...(report.store ? { store: { platform: report.store.platform, figures: report.store.figures.map(inputFigure) } } : {}),
  };
}

/** Every figure the commentary may quote: channels, top campaigns (slide columns) and store. */
function quotableFigures(report: ReportModel): Figure[] {
  return [
    ...report.figures,
    ...(report.campaigns?.top ?? []).flatMap((c) => c.figures.filter((f) => CAMPAIGN_METRICS.includes(f.metric))),
    ...(report.store?.figures ?? []),
  ];
}

/** Numbers the commentary may contain: every figure display (both languages) and the period's dates. */
export function allowedFor(report: ReportModel): Set<string> {
  const displays = quotableFigures(report).flatMap((f) => (f.display ? [f.display.en, f.display.ar] : []));
  return allowedNumbers(displays, report.period);
}

export async function generateCommentary(model: CommentaryModel | null, report: ReportModel): Promise<CommentaryResult> {
  const input = commentaryInput(report);
  const allowed = allowedFor(report);
  const names = namesToScrub(report);
  const check = (text: string) => validateText(text, allowed);
  const checkTemplate = (text: string) => validateText(scrubNames(text, names), allowed);
  const user = JSON.stringify(input);
  const attempts: CommentaryAttempt[] = [];
  let final: { ar: string; en: string; source: "llm" | "template" } | null = null;

  if (model) {
    let violations: string[] = [];
    for (const kind of ["llm", "llm_strict"] as const) {
      const system = kind === "llm" ? SYSTEM_PROMPT : SYSTEM_PROMPT + STRICT_ADDENDUM(violations);
      try {
        const output = await model.generate({ system, user });
        const ar = check(output.ar);
        const en = check(output.en);
        violations = [...ar.violations.map((v) => `ar: ${v}`), ...en.violations.map((v) => `en: ${v}`)];
        const empty = !output.ar.trim() || !output.en.trim();
        if (empty) violations.push("empty text");
        attempts.push({ attempt: attempts.length + 1, kind, ok: violations.length === 0, violations, error: null, output });
        if (violations.length === 0) {
          final = { ar: output.ar.trim(), en: output.en.trim(), source: "llm" };
          break;
        }
      } catch (err) {
        violations = [];
        attempts.push({
          attempt: attempts.length + 1, kind, ok: false, violations: [],
          error: err instanceof Error ? `${err.name}: ${err.message}`.slice(0, 500) : String(err), output: null,
        });
      }
    }
  }

  if (!final) {
    const t = templateCommentary(report);
    const bad = [...checkTemplate(t.ar).violations, ...checkTemplate(t.en).violations];
    attempts.push({ attempt: attempts.length + 1, kind: "template", ok: bad.length === 0, violations: bad, error: null, output: t });
    if (bad.length > 0) throw new Error(`Template commentary failed validation: ${bad.join("; ")}`);
    final = { ...t, source: "template" };
  }

  // Missing metrics are always stated, deterministically (never left to the model).
  const missing = notProvidedSentence(report);
  return {
    input,
    inputSha256: sha256OfJson(input),
    promptVersion: PROMPT_VERSION,
    systemPromptSha256: sha256OfJson(SYSTEM_PROMPT),
    model: model?.name ?? null,
    source: final.source,
    ar: missing ? `${final.ar}\n\n${missing.ar}` : final.ar,
    en: missing ? `${final.en}\n\n${missing.en}` : final.en,
    attempts,
  };
}

// Directional isolates keep numbers and Latin names in the right order inside Arabic text.
const iso = (s: string) => `⁦${s}⁩`;

/** Deterministic fallback: only figure display text and period dates, no arithmetic. */
export function templateCommentary(report: ReportModel): { ar: string; en: string } {
  const get = (scope: string, metric: string) => report.figures.find((f) => f.scope === scope && f.metric === metric);
  const scopes = report.channels.length > 1 ? [...report.channels.map((c) => c.scope), "total"] : report.channels.map((c) => c.scope);
  const ar: string[] = [`ملخص الأداء للفترة من ${iso(report.period.from)} إلى ${iso(report.period.to)}.`];
  const en: string[] = [`Performance summary for ${report.period.from} to ${report.period.to}.`];

  for (const scope of scopes) {
    const name = SCOPE_LABELS[scope] ?? { en: scope, ar: scope };
    const parts = (["spend", "impressions", "clicks", "conversions", "purchase_value", "roas"] as const)
      .map((m) => ({ m, f: get(scope, m) }))
      .filter((x) => x.f?.display);
    if (parts.length === 0) continue;
    ar.push(`${name.ar}: ${parts.map((x) => `${METRIC_LABELS[x.m].ar} ${iso(x.f!.display!.ar)}`).join("، ")}.`);
    en.push(`${name.en}: ${parts.map((x) => `${METRIC_LABELS[x.m].en.toLowerCase()} ${x.f!.display!.en}`).join(", ")}.`);
  }
  // Store sales (ADR-053/054): what the store itself sold and overall ROAS.
  const store = (m: MetricId) => report.store?.figures.find((f) => f.metric === m && f.display);
  const storeParts = (["store_net_sales", "store_orders", "overall_roas"] as const).map((m) => ({ m, f: store(m) })).filter((x) => x.f);
  if (storeParts.length > 0) {
    ar.push(`مبيعات المتجر: ${storeParts.map((x) => `${METRIC_LABELS[x.m].ar} ${iso(x.f!.display!.ar)}`).join("، ")}.`);
    en.push(`Store sales: ${storeParts.map((x) => `${METRIC_LABELS[x.m].en.toLowerCase()} ${x.f!.display!.en}`).join(", ")}.`);
  }
  // The highest-spending campaign, by name only when the name is safe to quote (see namesToScrub).
  const top = report.campaigns && report.campaigns.count >= 2 ? report.campaigns.top[0] : undefined;
  if (top) {
    const nm = campaignNameForModel(top.name);
    const quoted = nm && namesToScrub(report).includes(nm) ? nm : null;
    const ch = SCOPE_LABELS[top.platform] ?? { en: top.platform, ar: top.platform };
    const parts = (["spend", "roas"] as const).map((m) => ({ m, f: top.figures.find((f) => f.metric === m && f.display) })).filter((x) => x.f);
    if (parts.length > 0) {
      ar.push(`${quoted ? `أعلى الحملات إنفاقاً «${iso(quoted)}» على ${ch.ar}` : `أعلى الحملات إنفاقاً على ${ch.ar}`}: ${parts.map((x) => `${METRIC_LABELS[x.m].ar} ${iso(x.f!.display!.ar)}`).join("، ")}.`);
      en.push(`${quoted ? `The highest-spending campaign, "${quoted}" on ${ch.en}` : `The highest-spending campaign, on ${ch.en}`}: ${parts.map((x) => `${METRIC_LABELS[x.m].en.toLowerCase()} ${x.f!.display!.en}`).join(", ")}.`);
    }
  }
  for (const c of report.channels) {
    if (c.reconciliation === "drift") {
      const name = SCOPE_LABELS[c.scope] ?? { en: c.scope, ar: c.scope };
      ar.push(`أرقام ${name.ar} قيد المطابقة مع المنصة.`);
      en.push(`${name.en} figures are being reconciled with the platform.`);
    }
  }
  return { ar: ar.join(" "), en: en.join(" ") };
}

function notProvidedSentence(report: ReportModel): { ar: string; en: string } | null {
  const missing = report.figures.filter((f) => f.status !== "value");
  if (missing.length === 0) return null;
  const metrics = [...new Set(missing.map((f) => f.metric))];
  return {
    ar: `غير متوفر في هذا التقرير: ${metrics.map((m) => METRIC_LABELS[m].ar).join("، ")}.`,
    en: `Not available in this report: ${metrics.map((m) => METRIC_LABELS[m].en.toLowerCase()).join(", ")}.`,
  };
}
