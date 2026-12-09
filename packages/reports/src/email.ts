import { daysInclusive, hijriPeriod, sameHijriDatesYearBefore } from "@glio/core";
import { type Delta, figureDelta } from "./delta.ts";
import { type Figure, METRIC_ORDER, type MetricId, type ReportModel, SCOPE_LABELS, metricLabel } from "./figures.ts";

/**
 * The report email: built ONLY from a stored report snapshot (the same figures
 * and display text as the dashboard) and its validated commentary. Nothing
 * here computes a figure: the change vs the stored comparison period is the dashboard's exact calculation
 * (`figureDelta`, ADR-062), rounded only for display. Every value is HTML-escaped. Arabic emails
 * are right-to-left, with numbers isolated so they keep their order.
 */

export type EmailLang = "ar" | "en";

export interface ReportEmailInput {
  report: ReportModel;
  commentary: { ar: string; en: string; source: "llm" | "template" };
  clientName: string;
  lang: EmailLang;
  /** Link to the snapshot in GLIO (for people with a GLIO account). */
  snapshotUrl?: string;
  /** Read-only share link (works without a GLIO account); preferred over snapshotUrl. */
  shareUrl?: string;
  shareDays?: number;
  /** Who to write to for questions or to stop these emails. */
  contactEmail: string;
  /** This recipient's own unsubscribe link (one click, no account). */
  unsubscribeUrl?: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const T = {
  ar: {
    title: "تقرير الأداء الإعلاني",
    period: "الفترة",
    summary: "الملخص",
    summaryLlm: "كُتب بالذكاء الاصطناعي، وكل رقم فيه مطابق للأرقام أدناه",
    summaryTemplate: "ملخص تلقائي من الأرقام",
    figures: "الأرقام",
    notProvided: "غير متوفر من المنصة",
    notApplicable: "لا ينطبق",
    recon: { ok: "مطابق للمنصة", drift: "قيد المطابقة: فرق أكبر من 0.5%", not_comparable: "تعذّرت المقارنة", unchecked: "لم تتم المطابقة بعد" },
    noData: "لا توجد بيانات إعلانية لهذه الفترة.",
    open: "عرض التقرير في GLIO",
    openShared: "عرض التقرير كاملًا",
    shareValid: (d: number) => `يعمل الرابط لمدة ${d} يومًا ولا يحتاج إلى حساب.`,
    trust: "كل رقم في هذا التقرير مصدره بيانات المنصة الإعلانية نفسها، ومطابَق مع مجاميعها.",
    why: "وصلك هذا البريد لأنك مُضاف كمستلم لتقارير هذا العميل. للاستفسار أو لإيقاف هذه الرسائل راسلنا على",
    whyShort: "وصلك هذا البريد لأنك مُضاف كمستلم لتقارير هذا العميل.",
    unsubscribe: "إيقاف هذه الرسائل",
    questions: "للاستفسار راسلنا على",
    subject: (client: string, from: string, to: string) => `تقرير أداء ${client}: ${from} إلى ${to}`,
    range: (from: string, to: string) => `من ${from} إلى ${to}`,
    store: "مبيعات المتجر",
    storeNote: "العائد الإجمالي = صافي مبيعات المتجر ÷ كل الإنفاق الإعلاني، فلا يعتمد على ما تنسبه المنصات لنفسها.",
    storeMissing: (d: number, n: number) => `مبيعات المتجر غير مضمّنة: لدى GLIO ${d} من ${n} يوماً من المتجر لهذه الفترة.`,
    campaigns: "أعلى الحملات إنفاقاً",
    campaign: "الحملة",
    unnamed: (id: string) => `حملة ${id}`,
    topOf: (n: number, count: number) => `أعلى ${n} من ${count} حملة أنفقت في الفترة.`,
    comparedWith: "التغيّر مقارنة مع",
    previousRange: (from: string, to: string) => `الفترة السابقة (من ${from} إلى ${to})`,
    hijriYear: (h: string) => `نفس التواريخ الهجرية من العام الماضي (${h})`,
    noCompare: "لا مقارنة بالفترة السابقة: لم يُزامن GLIO تلك الفترة كاملة.",
    noCompareHijri: (h: string) => `لا مقارنة بنفس التواريخ الهجرية من العام الماضي (${h}): لم يُزامن GLIO تلك الفترة كاملة.`,
    daysDiffer: (a: number, b: number) => `الفترتان مختلفتان في الطول (${a} يومًا مقابل ${b} يومًا)، والأرقام غير معدّلة.`,
    newCampaign: "جديدة",
  },
  en: {
    title: "Ad performance report",
    period: "Period",
    summary: "Summary",
    summaryLlm: "Written by AI; every number in it matches the figures below",
    summaryTemplate: "Automatic summary from the figures",
    figures: "Figures",
    notProvided: "Not provided by platform",
    notApplicable: "Not applicable",
    recon: { ok: "Matches the platform", drift: "Being reconciled: difference above 0.5%", not_comparable: "Could not compare", unchecked: "Not reconciled yet" },
    noData: "No advertising data for this period.",
    open: "Open the report in GLIO",
    openShared: "View the full report",
    shareValid: (d: number) => `The link works for ${d} days and needs no account.`,
    trust: "Every figure in this report comes from the ad platform's own data and is checked against its totals.",
    why: "You received this because you were added as a report recipient for this client. For questions, or to stop these emails, write to",
    whyShort: "You received this because you were added as a report recipient for this client.",
    unsubscribe: "Unsubscribe from these emails",
    questions: "Questions? Write to",
    subject: (client: string, from: string, to: string) => `${client} performance report: ${from} to ${to}`,
    range: (from: string, to: string) => `${from} to ${to}`,
    store: "Store sales",
    storeNote: "Overall return on ad spend = store net sales ÷ all ad spend, so it doesn't depend on what the platforms credit to themselves.",
    storeMissing: (d: number, n: number) => `Store sales not included: GLIO has ${d} of the period's ${n} days from the store.`,
    campaigns: "Top campaigns by spend",
    campaign: "Campaign",
    unnamed: (id: string) => `Campaign ${id}`,
    topOf: (n: number, count: number) => `Top ${n} of ${count} campaigns that spent in the period.`,
    comparedWith: "Change compared with",
    previousRange: (from: string, to: string) => `the previous period (${from} to ${to})`,
    hijriYear: (h: string) => `the same Hijri dates last year (${h})`,
    noCompare: "No comparison with the previous period: GLIO hasn't synced that whole period.",
    noCompareHijri: (h: string) => `No comparison with the same Hijri dates last year (${h}): GLIO hasn't synced that whole period.`,
    daysDiffer: (a: number, b: number) => `The periods differ in length (${a} vs ${b} days); totals aren't adjusted.`,
    newCampaign: "New",
  },
} as const;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const NUMBERISH = /([0-9٠-٩۰-۹](?:[0-9٠-٩۰-۹.,٫٬:\/\-%٪]*[0-9٠-٩۰-۹%٪])?)/g;

/** Escape, then wrap numbers in left-to-right spans so Arabic layout can't reorder them. */
export function isolateHtml(text: string): string {
  return text
    .split(NUMBERISH)
    .map((part, i) => (i % 2 === 1 ? `<span dir="ltr" style="unicode-bidi:isolate">${escapeHtml(part)}</span>` : escapeHtml(part)))
    .join("");
}

const TONE = { good: "#0d6b58", bad: "#b42318", neutral: "#56606b" } as const;
const arrow = (d: Delta, text: boolean) => (d.direction === "up" ? (text ? "↑" : "▲") : d.direction === "down" ? (text ? "↓" : "▼") : "■");
/** The change under a value: arrow and percent, green when good for the advertiser, red when bad, grey for spend. */
function deltaHtml(d: Delta | null): string {
  return d ? `<br><span style="font-size:12px;color:${TONE[d.tone]}">${arrow(d, false)} <span dir="ltr" style="unicode-bidi:isolate">${d.percent}%</span></span>` : "";
}
const sameHijri = (from: string, to: string): [string, string] => {
  const p = sameHijriDatesYearBefore(from, to);
  return [p.from, p.to];
};
const deltaText = (d: Delta | null) => (d ? ` (${arrow(d, true)} ${d.percent}%)` : "");

/** Single line, no control characters (subjects end up in mail headers). */
function headerSafe(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

export function renderReportEmail(input: ReportEmailInput): RenderedEmail {
  const { report, lang } = input;
  const t = T[lang];
  const dir = lang === "ar" ? "rtl" : "ltr";
  const align = lang === "ar" ? "right" : "left";
  const { from, to } = report.period;
  const subject = headerSafe(t.subject(input.clientName, from, to));
  const commentary = lang === "ar" ? input.commentary.ar : input.commentary.en;

  const scopes = [...report.channels.map((c) => c.scope), ...(report.figures.some((f) => f.scope === "total") ? ["total"] : [])];
  const reconOf = (scope: string) => report.channels.find((c) => c.scope === scope)?.reconciliation;
  const scopeLabel = (scope: string) => SCOPE_LABELS[scope]?.[lang] ?? SCOPE_LABELS[scope.split("_")[0]!]?.[lang] ?? scope;

  // The stored comparison (ADR-051/061): previous period or the same Hijri dates last year.
  const prev = report.comparison;
  const hijriYear = report.comparisonBasis === "hijri_year";
  const prevOf = (scope: string, m: MetricId) => (scope === "store" ? prev?.store : prev?.figures)?.find((f) => f.scope === scope && f.metric === m);
  const change = (f: Figure | undefined, scope: string) => (prev && f ? figureDelta(f, prevOf(scope, f.metric)) : null);
  const compareNotes: Array<{ text: string; warn: boolean }> = [];
  if (prev) {
    const what = hijriYear ? t.hijriYear(hijriPeriod(prev.period.from, prev.period.to, lang)) : t.previousRange(prev.period.from, prev.period.to);
    compareNotes.push({ text: `${t.comparedWith} ${what}`, warn: false });
    const a = daysInclusive(from, to);
    const b = daysInclusive(prev.period.from, prev.period.to);
    if (a !== b) compareNotes.push({ text: t.daysDiffer(a, b), warn: true });
  } else if (report.comparisonMissing === "not_synced") {
    const h = hijriYear ? hijriPeriod(...sameHijri(from, to), lang) : null;
    compareNotes.push({ text: h ? t.noCompareHijri(h) : t.noCompare, warn: true });
  }
  const textLines: string[] = [t.title, input.clientName, `${t.period}: ${t.range(from, to)}`, ...compareNotes.map((n) => n.text), "", `${t.summary}:`, commentary, ""];
  let sections = "";
  for (const scope of scopes) {
    const recon = reconOf(scope);
    const rows = report.figures
      .filter((f) => f.scope === scope)
      .sort((a, b) => METRIC_ORDER.indexOf(a.metric) - METRIC_ORDER.indexOf(b.metric))
      .map((f) => {
        const label = metricLabel(f.metric, lang, report.valueSources);
        const value = f.status === "value" && f.display ? f.display[lang] : f.status === "not_applicable" ? t.notApplicable : t.notProvided;
        const d = change(f, scope);
        textLines.push(`${scopeLabel(scope)} - ${label}: ${value}${deltaText(d)}`);
        const valueHtml = f.status === "value"
          ? `<strong dir="ltr" style="unicode-bidi:isolate">${escapeHtml(value)}</strong>${deltaHtml(d)}`
          : `<span style="color:#56606b">${escapeHtml(value)}</span>`;
        return `<tr><td style="padding:8px 0;border-bottom:1px solid #e6e9ee;color:#56606b">${escapeHtml(label)}</td>`
          + `<td style="padding:8px 0;border-bottom:1px solid #e6e9ee;text-align:${lang === "ar" ? "left" : "right"}">${valueHtml}</td></tr>`;
      })
      .join("");
    const badge = recon ? `<span style="font-size:13px;color:${recon === "ok" ? "#0d6b58" : "#8a4b00"}">${isolateHtml(t.recon[recon])}</span>` : "";
    if (recon) textLines.push(`${scopeLabel(scope)}: ${t.recon[recon]}`);
    textLines.push("");
    sections += `<h3 style="margin:24px 0 4px;font-size:16px">${escapeHtml(scopeLabel(scope))}</h3>${badge}`
      + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:8px">${rows}</table>`;
  }
  if (scopes.length === 0) {
    sections = `<p style="color:#56606b">${escapeHtml(t.noData)}</p>`;
    textLines.push(t.noData, "");
  }

  // Store sales (ADR-053/056): the stored store figures, or why there are none.
  const valueText = (f: Figure | undefined) =>
    !f ? "—" : f.status === "value" && f.display ? f.display[lang] : f.status === "not_applicable" ? t.notApplicable : t.notProvided;
  const cell = "padding:8px 0;border-bottom:1px solid #e6e9ee";
  const end = lang === "ar" ? "left" : "right";
  const valueCell = (f: Figure | undefined) => f?.status === "value"
    ? `<strong dir="ltr" style="unicode-bidi:isolate">${escapeHtml(valueText(f))}</strong>`
    : `<span style="color:#56606b">${escapeHtml(valueText(f))}</span>`;
  if (report.store) {
    const order: MetricId[] = ["store_net_sales", "overall_roas", "store_orders", "store_aov"];
    const storeName = SCOPE_LABELS[report.store.platform]?.[lang] ?? report.store.platform;
    textLines.push(`${t.store} (${storeName})`);
    const rows = order.map((m) => {
      const f = report.store!.figures.find((x) => x.metric === m);
      const d = change(f, "store");
      textLines.push(`${metricLabel(m, lang)}: ${valueText(f)}${deltaText(d)}`);
      return `<tr><td style="${cell};color:#56606b">${escapeHtml(metricLabel(m, lang))}</td><td style="${cell};text-align:${end}">${valueCell(f)}${deltaHtml(d)}</td></tr>`;
    }).join("");
    textLines.push(t.storeNote, "");
    sections += `<h3 style="margin:24px 0 4px;font-size:16px">${escapeHtml(t.store)} · ${escapeHtml(storeName)}</h3>`
      + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:8px">${rows}</table>`
      + `<p style="margin:8px 0 0;font-size:12px;color:#56606b">${isolateHtml(t.storeNote)}</p>`;
  } else if (report.storeMissing) {
    const note = t.storeMissing(report.storeMissing.daysWithData, report.storeMissing.periodDays);
    textLines.push(note, "");
    sections += `<p style="margin:20px 0 0;font-size:13px;color:#8a4b00">${isolateHtml(note)}</p>`;
  }
  // Top campaigns (ADR-052/056): name, channel, spend and return on ad spend, as on the slide.
  const camps = report.campaigns && report.campaigns.count >= 2 ? report.campaigns : null;
  if (camps) {
    textLines.push(`${t.campaigns}:`);
    const rows = camps.top.map((c, i) => {
      const name = c.name ?? t.unnamed(c.scope.split(":").slice(2).join(":"));
      const ch = SCOPE_LABELS[c.platform]?.[lang] ?? c.platform;
      const spend = c.figures.find((f) => f.metric === "spend");
      const roas = c.figures.find((f) => f.metric === "roas");
      // The same campaign in the comparison period: no figures then = it's new (no change shown).
      const before = prev?.campaigns?.find((x) => x.scope === c.scope);
      const isNew = Boolean(before && before.figures.length === 0);
      const cd = (f: Figure | undefined) => (before && f ? figureDelta(f, before.figures.find((x) => x.metric === f.metric)) : null);
      const [ds, dr] = [cd(spend), cd(roas)];
      textLines.push(`${i + 1}. ${name} (${ch})${isNew ? ` [${t.newCampaign}]` : ""}: ${metricLabel("spend", lang)} ${valueText(spend)}${deltaText(ds)}, ${metricLabel("roas", lang)} ${valueText(roas)}${deltaText(dr)}`);
      const badge = isNew ? ` <span style="font-size:11px;color:#1d4ed8;background:#e8effd;border-radius:6px;padding:1px 6px">${escapeHtml(t.newCampaign)}</span>` : "";
      return `<tr><td style="${cell}"><span dir="auto" style="unicode-bidi:isolate">${escapeHtml(name)}</span>${badge}<br><span style="font-size:12px;color:#56606b">${escapeHtml(ch)}</span></td>`
        + `<td style="${cell};text-align:${end};white-space:nowrap">${valueCell(spend)}${deltaHtml(ds)}</td><td style="${cell};text-align:${end};white-space:nowrap">${valueCell(roas)}${deltaHtml(dr)}</td></tr>`;
    }).join("");
    const head = `<tr><th style="${cell};text-align:${align};font-size:12px;color:#56606b;font-weight:600">${escapeHtml(t.campaign)}</th>`
      + `<th style="${cell};text-align:${end};font-size:12px;color:#56606b;font-weight:600">${escapeHtml(metricLabel("spend", lang))}</th>`
      + `<th style="${cell};text-align:${end};font-size:12px;color:#56606b;font-weight:600;padding-inline-start:12px">${escapeHtml(metricLabel("roas", lang))}</th></tr>`;
    const more = camps.count > camps.top.length ? t.topOf(camps.top.length, camps.count) : "";
    if (more) textLines.push(more);
    textLines.push("");
    sections += `<h3 style="margin:24px 0 4px;font-size:16px">${escapeHtml(t.campaigns)}</h3>`
      + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:8px">${head}${rows}</table>`
      + (more ? `<p style="margin:8px 0 0;font-size:12px;color:#56606b">${isolateHtml(more)}</p>` : "");
  }

  const target = input.shareUrl ?? input.snapshotUrl;
  const label = input.shareUrl ? t.openShared : t.open;
  const button = target
    ? `<p style="margin:28px 0 8px"><a href="${escapeHtml(target)}" style="background:#2563eb;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;display:inline-block">${escapeHtml(label)}</a></p>`
      + (input.shareUrl ? `<p style="margin:0 0 20px;font-size:12px;color:#56606b">${isolateHtml(t.shareValid(input.shareDays ?? 30))}</p>` : "")
    : "";
  if (target) textLines.push(`${label}: ${target}`, "");
  if (input.unsubscribeUrl) {
    textLines.push(t.trust, t.whyShort, `${t.unsubscribe}: ${input.unsubscribeUrl}`, `${t.questions} ${input.contactEmail}`, "GLIO · glioagency.org");
  } else {
    textLines.push(t.trust, `${t.why} ${input.contactEmail}`, "GLIO · glioagency.org");
  }
  const mail = `<a href="mailto:${escapeHtml(input.contactEmail)}" style="color:#2563eb">${escapeHtml(input.contactEmail)}</a>`;
  const footer = input.unsubscribeUrl
    ? `${escapeHtml(t.whyShort)} <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#2563eb">${escapeHtml(t.unsubscribe)}</a>.<br>${escapeHtml(t.questions)} ${mail}`
    : `${escapeHtml(t.why)} ${mail}`;

  const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;background:#f3f5f8;font-family:Tahoma,Arial,'Segoe UI',sans-serif;color:#1b1f23">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f8"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden" dir="${dir}">
<tr><td style="background:#050b18;padding:20px 28px;text-align:${align}"><span style="color:#ffffff;font-weight:800;font-size:20px;letter-spacing:1px">GLIO<span style="color:#60a5fa">.</span></span></td></tr>
<tr><td style="padding:28px;text-align:${align}" dir="${dir}">
<p style="margin:0;color:#56606b;font-size:14px">${escapeHtml(t.title)}</p>
<h1 style="margin:4px 0 8px;font-size:22px">${escapeHtml(input.clientName)}</h1>
<p style="margin:0;color:#56606b">${escapeHtml(t.period)}: ${isolateHtml(t.range(from, to))}</p>
${compareNotes.map((n) => `<p style="margin:4px 0 0;font-size:13px;color:${n.warn ? "#8a4b00" : "#56606b"}">${isolateHtml(n.text)}</p>`).join("")}
<h2 style="margin:28px 0 4px;font-size:17px">${escapeHtml(t.summary)}</h2>
<p style="margin:0 0 6px;font-size:12px;color:#56606b">${isolateHtml(input.commentary.source === "llm" ? t.summaryLlm : t.summaryTemplate)}</p>
<p style="margin:0;font-size:15px;line-height:1.7;white-space:pre-line">${isolateHtml(commentary)}</p>
<h2 style="margin:28px 0 0;font-size:17px">${escapeHtml(t.figures)}</h2>
${sections}
${button}
<p style="margin:28px 0 0;font-size:12px;color:#56606b;line-height:1.6">${isolateHtml(t.trust)}<br>${footer}</p>
</td></tr>
<tr><td style="padding:16px 28px;background:#f8fafc;color:#56606b;font-size:12px;text-align:${align}">GLIO · <a href="https://www.glioagency.org" style="color:#56606b">glioagency.org</a></td></tr>
</table></td></tr></table>
</body></html>`;

  return { subject, html, text: textLines.join("\n") };
}
