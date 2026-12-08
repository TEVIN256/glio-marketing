import { type Figure, METRIC_ORDER, type MetricId, type ReportModel, SCOPE_LABELS, metricLabel } from "@glio/reports";
import type { Dict, Lang } from "@/lib/i18n";
import { figureDelta } from "@/lib/delta";
import { daysInclusive, hijriPeriod, sameHijriDatesYearBefore } from "@glio/core";
import type { CalendarPref } from "@/lib/dates";
import { isolateNumbers } from "./ReportView";

/**
 * A stored report snapshot as 16:9 slides in GLIO's deck style (dark navy, blue glows, glowing
 * wordmark). Renders the snapshot exactly as stored and computes nothing: every number is a figure's
 * own display text, and each figure links to its provenance page when `figureHref` is given.
 * Prints one slide per 16:9 landscape page with no margins or blank pages (page size set below, print rules in globals.css).
 */

const HEADLINE: MetricId[] = ["spend", "purchase_value", "roas", "conversions", "cpa", "clicks"];
const SECONDARY: MetricId[] = ["impressions", "ctr", "cpc"];
const TABLE: MetricId[] = ["spend", "purchase_value", "roas", "conversions", "cpa"];
const STORE: MetricId[] = ["store_net_sales", "overall_roas", "store_orders", "store_aov"];

export interface ReportDeckProps {
  report: ReportModel;
  commentary: { ar: string; en: string; source: "llm" | "template" };
  clientName: string;
  lang: Lang;
  t: Dict;
  figureHref?: (figureId: string) => string;
  /** The viewer's calendar setting (ADR-060): "both" adds the Hijri period on the cover; "hijri" leads with it. */
  calendar?: CalendarPref;
}

/** "1 – 30 November 2026" / "1 – 30 نوفمبر 2026" (Gregorian, Western digits). */
export function deckPeriod(from: string, to: string, lang: Lang): string {
  const loc = lang === "ar" ? "ar-SA-u-ca-gregory-nu-latn" : "en-GB";
  const d = (s: string) => new Date(`${s}T12:00:00Z`);
  const fmt = (s: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(loc, { timeZone: "UTC", ...o }).format(d(s));
  const full = { day: "numeric", month: "long", year: "numeric" } as const;
  if (from === to) return fmt(from, full);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${fmt(from, { day: "numeric" })} – ${fmt(to, full)}`;
  if (from.slice(0, 4) === to.slice(0, 4)) return `${fmt(from, { day: "numeric", month: "long" })} – ${fmt(to, full)}`;
  return `${fmt(from, full)} – ${fmt(to, full)}`;
}

export function ReportDeck({ report, commentary, clientName, lang, t, figureHref, calendar = "gregorian" }: ReportDeckProps) {
  const channels = report.channels.map((c) => c.scope);
  const hasTotal = report.figures.some((f) => f.scope === "total");
  const headScope = hasTotal ? "total" : channels[0] ?? "total";
  const fig = (scope: string, m: MetricId) => report.figures.find((f) => f.scope === scope && f.metric === m);
  const scopeName = (s: string) => SCOPE_LABELS[s]?.[lang] ?? s;
  const gregPeriod = (from: string, to: string) => deckPeriod(from, to, lang);
  const hijri = (from: string, to: string) => hijriPeriod(from, to, lang);
  // Slide kickers use one calendar; the cover shows the other one too when the viewer wants both.
  const periodOf = (from: string, to: string) => (calendar === "hijri" ? hijri(from, to) : gregPeriod(from, to));
  const period = periodOf(report.period.from, report.period.to);
  const coverSecond = calendar === "both" ? hijri(report.period.from, report.period.to)
    : calendar === "hijri" ? gregPeriod(report.period.from, report.period.to) : null;
  const allOk = report.channels.length > 0 && report.channels.every((c) => c.reconciliation === "ok");
  const anyDrift = report.channels.some((c) => c.reconciliation === "drift");
  const reconNote = allOk ? t.deckReconOk : anyDrift ? t.deckReconDrift : t.deckReconPartial;
  const multi = channels.length > 1;
  // Top campaigns (ADR-052): a slide when at least two campaigns spent (one campaign would repeat The Results).
  const camps = report.campaigns && report.campaigns.count >= 2 ? report.campaigns : null;
  // Store sales (ADR-053): a slide right after The Results; `so` shifts the later page numbers.
  const store = report.store ?? null;
  const so = store ? 1 : 0;
  const total = 2 + so + (multi ? 1 + channels.length : 0) + (camps ? 1 : 0) + 1;
  // Previous period (stored with the report since 2026-12-06, ADR-051); the change is computed exactly from both figures.
  const prev = report.comparison;
  const prevFig = (scope: string, m: MetricId) => (scope === "store" ? prev?.store : prev?.figures)?.find((f) => f.scope === scope && f.metric === m);
  const isRoas = (m: MetricId) => m === "roas" || m === "overall_roas";
  // Same Hijri dates last year (ADR-061): named by its Hijri dates whatever the viewer's calendar, since that is what it means.
  const hijriYear = report.comparisonBasis === "hijri_year";
  const vsPrev = !prev ? ""
    : hijriYear ? ` · ${t.deckVsHijriYear.replace("{period}", hijri(prev.period.from, prev.period.to))}`
    : ` · ${t.deckVs.replace("{period}", periodOf(prev.period.from, prev.period.to))}`;
  const missingHijri = hijriYear ? sameHijriDatesYearBefore(report.period.from, report.period.to) : null;
  // Hijri months have 29 or 30 days, so the two periods can differ by a day: say so rather than adjust totals.
  const lenNow = daysInclusive(report.period.from, report.period.to);
  const lenPrev = prev ? daysInclusive(prev.period.from, prev.period.to) : lenNow;
  const prevCampaign = (scope: string) => prev?.campaigns?.find((c) => c.scope === scope);

  // A figure's own display text; return on ad spend gets its "×" (the value itself is unchanged).
  const value = (f: Figure | undefined) => (f && f.status === "value" && f.display ? `${f.display[lang]}${isRoas(f.metric) ? "×" : ""}` : null);
  const Tile = ({ f, m, small, scope }: { f: Figure | undefined; m: MetricId; small?: boolean; scope: string }) => {
    const label = metricLabel(m, lang, report.valueSources);
    const v = value(f);
    const d = prev ? figureDelta(f, prevFig(scope, m)) : null;
    const body = (
      <>
        <span className="deck-kpi-label">{label}</span>
        <span className={v ? "deck-kpi-value num" : "deck-kpi-value deck-missing"} dir={v && isRoas(m) ? "ltr" : undefined}>
          {v ?? (f?.status === "not_applicable" ? t.notApplicable : t.notProvided)}
        </span>
        {d && (
          <span className={`deck-delta ${d.tone}`}>
            {d.direction === "up" ? "▲" : d.direction === "down" ? "▼" : "■"} <span className="num">{d.percent}%</span>
          </span>
        )}
      </>
    );
    const cls = small ? "deck-kpi small" : "deck-kpi";
    return v && figureHref && f
      ? <a className={cls} href={figureHref(f.id)} aria-label={`${label}: ${v}. ${t.viewSource}`}>{body}</a>
      : <div className={cls}>{body}</div>;
  };
  const Foot = ({ note, page }: { note: string; page: number }) => (
    <div className="deck-foot">
      <span className="deck-foot-mark">GLIO<span>.</span></span>
      <span>{note}</span>
      <span className="num">{page} / {total}</span>
    </div>
  );

  return (
    <div className="deck" dir={lang === "ar" ? "rtl" : "ltr"} lang={lang}>
      {/* Printing a report: 16:9 landscape pages with no margins, one slide each (only pages that show a deck). */}
      <style>{"@page { size: 16in 9in; margin: 0; }"}</style>
      <section className="deck-slide deck-cover" aria-label={t.deckReport}>
        <div className="deck-inner">
          {/* GLIO's own logo artwork (glow included), taken from the brand deck template; not re-typed text. */}
          <img className="deck-logo" src="/glio-logo-glow.png" alt="GLIO" width={1400} height={676} decoding="sync" loading="eager" />
          <div className="deck-cover-title">
            <div className="l1">{t.deckPerformance}</div>
            <div className="l2">{t.deckReport}</div>
            <div className="client"><bdi>{clientName}</bdi></div>
            <div className="period">{period}</div>
            {coverSecond && <div className="period period-alt">{coverSecond}</div>}
          </div>
        </div>
      </section>

      <section className="deck-slide" aria-labelledby="deck-results">
        <div className="deck-inner">
          <h2 id="deck-results" className="deck-title">{t.deckResults}</h2>
          <p className="deck-kicker">{scopeName(headScope)} · {period}{vsPrev}</p>
          {report.comparisonMissing === "not_synced" && (
            <p className="deck-note">{missingHijri ? t.deckNoComparisonHijri.replace("{period}", hijri(missingHijri.from, missingHijri.to)) : t.deckNoComparison}</p>
          )}
          {prev && lenPrev !== lenNow && (
            <p className="deck-note">{t.deckDaysDiffer.replace("{a}", String(lenNow)).replace("{b}", String(lenPrev))}</p>
          )}
          {report.storeMissing && (
            <p className="deck-note">
              {t.deckStoreMissing.replace("{days}", String(report.storeMissing.daysWithData)).replace("{total}", String(report.storeMissing.periodDays))}
            </p>
          )}
          <div className="deck-grid">
            {HEADLINE.map((m) => <Tile key={m} f={fig(headScope, m)} m={m} scope={headScope} />)}
          </div>
          <div className="deck-grid small">
            {SECONDARY.map((m) => <Tile key={m} f={fig(headScope, m)} m={m} scope={headScope} small />)}
          </div>
          <Foot note={reconNote} page={2} />
        </div>
      </section>

      {store && (
        <section className="deck-slide" aria-labelledby="deck-store">
          <div className="deck-inner">
            <h2 id="deck-store" className="deck-title">{t.deckStore}</h2>
            <p className="deck-kicker">{scopeName(store.platform)}{store.name ? <> · <bdi>{store.name}</bdi></> : null} · {period}{vsPrev}</p>
            <div className="deck-grid two">
              {STORE.map((m) => <Tile key={m} f={store.figures.find((f) => f.metric === m)} m={m} scope="store" />)}
            </div>
            <p className="deck-store-note">
              {t.deckStoreRoasNote.replace("{spend}", value(fig(headScope, "spend")) ?? "—")}
              {store.cancelledOrders > 0 && <> {t.deckStoreCancelled.replace("{n}", String(store.cancelledOrders))}</>}
              {store.partialRefunds > 0 && <> {t.deckStorePartial.replace("{n}", String(store.partialRefunds))}</>}
            </p>
            <Foot note={t.deckStoreFoot} page={3} />
          </div>
        </section>
      )}

      {multi && (
        <section className="deck-slide" aria-labelledby="deck-channels">
          <div className="deck-inner">
            <h2 id="deck-channels" className="deck-title">{t.deckByChannel}</h2>
            <p className="deck-kicker">{t.deckByChannelKicker}</p>
            <table className="deck-table">
              <thead>
                <tr>
                  <th scope="col">{t.deckChannel}</th>
                  {TABLE.map((m) => <th key={m} scope="col" className="n">{metricLabel(m, lang, report.valueSources)}</th>)}
                </tr>
              </thead>
              <tbody>
                {channels.map((s) => (
                  <tr key={s}>
                    <th scope="row">{scopeName(s)}</th>
                    {TABLE.map((m) => {
                      const f = fig(s, m);
                      const v = value(f);
                      return (
                        <td key={m} className="n">
                          {v && figureHref && f
                            ? <a href={figureHref(f.id)} className="num" dir={m === "roas" ? "ltr" : undefined}>{v}</a>
                            : <span className={v ? "num" : "deck-missing"} dir={v && m === "roas" ? "ltr" : undefined}>{v ?? "—"}</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <Foot note={reconNote} page={3 + so} />
          </div>
        </section>
      )}

      {multi && channels.map((s, i) => (
        <section key={s} className="deck-slide" aria-labelledby={`deck-ch-${s}`}>
          <div className="deck-inner">
            <h2 id={`deck-ch-${s}`} className="deck-title">{scopeName(s)}</h2>
            <p className="deck-kicker">{period}{vsPrev}</p>
            <div className="deck-grid">
              {HEADLINE.map((m) => <Tile key={m} f={fig(s, m)} m={m} scope={s} />)}
            </div>
            <div className="deck-grid small">
              {SECONDARY.map((m) => <Tile key={m} f={fig(s, m)} m={m} scope={s} small />)}
            </div>
            <Foot note={report.channels.find((c) => c.scope === s)?.reconciliation === "ok" ? t.reconOk : reconNote} page={4 + so + i} />
          </div>
        </section>
      ))}

      {camps && (
        <section className="deck-slide" aria-labelledby="deck-campaigns">
          <div className="deck-inner">
            <h2 id="deck-campaigns" className="deck-title">{t.deckTopCampaigns}</h2>
            <p className="deck-kicker">{t.deckTopCampaignsKicker.replace("{period}", period)}{vsPrev}</p>
            <table className="deck-table deck-campaigns">
              <thead>
                <tr>
                  <th scope="col">{t.deckCampaign}</th>
                  {TABLE.map((m) => <th key={m} scope="col" className="n">{metricLabel(m, lang, report.valueSources)}</th>)}
                </tr>
              </thead>
              <tbody>
                {camps.top.map((c) => {
                  const before = prevCampaign(c.scope);
                  const isNew = before !== undefined && before.figures.length === 0;
                  const id = c.scope.split(":").slice(2).join(":");
                  return (
                    <tr key={c.scope}>
                      <th scope="row">
                        <span className="deck-camp-name" dir="auto">{c.name ?? t.deckUnnamedCampaign.replace("{id}", id)}</span>
                        <span className="deck-camp-sub">
                          {scopeName(c.platform)}
                          {isNew && <span className="deck-camp-new">{t.deckNewCampaign}</span>}
                        </span>
                      </th>
                      {TABLE.map((m) => {
                        const f = c.figures.find((x) => x.metric === m);
                        const v = value(f);
                        const d = before ? figureDelta(f, before.figures.find((x) => x.metric === m)) : null;
                        return (
                          <td key={m} className="n">
                            {v && figureHref && f
                              ? <a href={figureHref(f.id)} className="num" dir={m === "roas" ? "ltr" : undefined}>{v}</a>
                              : <span className={v ? "num" : "deck-missing"} dir={v && m === "roas" ? "ltr" : undefined}>{v ?? "—"}</span>}
                            {d && (
                              <span className={`deck-delta ${d.tone}`}>
                                {d.direction === "up" ? "▲" : d.direction === "down" ? "▼" : "■"} <span className="num">{d.percent}%</span>
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Foot
              note={camps.count > camps.top.length
                ? t.deckTopOf.replace("{n}", String(camps.top.length)).replace("{count}", String(camps.count))
                : t.deckAllCampaigns.replace("{count}", String(camps.count))}
              page={total - 1}
            />
          </div>
        </section>
      )}

      <section className="deck-slide" aria-labelledby="deck-meaning">
        <div className="deck-inner">
          <h2 id="deck-meaning" className="deck-title">{t.deckMeaning}</h2>
          <p className="deck-kicker">{commentary.source === "llm" ? t.deckMeaningAi : t.deckMeaningTemplate}</p>
          <p className={`deck-commentary${(lang === "ar" ? commentary.ar : commentary.en).length > 900 ? " long" : ""}`}>
            {isolateNumbers(lang === "ar" ? commentary.ar : commentary.en)}
          </p>
          <Foot note={t.deckAiNote} page={total} />
        </div>
      </section>
    </div>
  );
}
