import { Fragment } from "react";
import { notFound } from "next/navigation";
import { DEMO_EXTERNAL_ID } from "@glio/connectors";
import { addDays, daysInclusive, hijriPeriod, minorUnitDigits, todayIn } from "@glio/core";
import { type Figure, METRIC_LABELS, METRIC_ORDER, type MetricId, SCOPE_LABELS, metricLabel, previousPeriodSynced } from "@glio/reports";
import { CampaignTable } from "@/components/app/CampaignTable";
import { TodayPanel } from "@/components/app/TodayPanel";
import { breakEvenRoas, marginToBasisPoints, profitAfterAds, standing } from "@/lib/break-even";
import { HOUR_METRICS, type HourMetric, loadToday } from "@/lib/today";
import { summarize as summarizeOnboarding } from "@/lib/onboarding";
import { DateRange } from "@/components/app/DateRange";
import { CompareBar } from "@/components/app/CompareBar";
import { parseCompare } from "@/lib/seasons";
import { ALERT_KINDS, type AlertLike, type AlertSettingsRow, DEFAULT_ALERT_SETTINGS_ROW, alertLine, alertTitle, currentAlerts, spikeMultipleText } from "@/lib/alerts";
import { Kpi } from "@/components/app/Kpi";
import { PageHeader } from "@/components/app/PageHeader";
import { TrendChart } from "@/components/app/TrendChart";
import { shortDate } from "@/lib/short-date";
import { type SyncRunRow, accountSyncs, connectionState } from "@/lib/sync-status";
import type { DateFormat } from "@/lib/dates";
import { isolateNumbers } from "@/components/ReportView";
import { clientAccess } from "@/lib/authz";
import { CHART_METRICS, type ChartMetric, loadOverview } from "@/lib/dashboard";
import { type Period, type PresetKey, PRESET_KEYS, figureDelta, matchPreset, presetPeriod } from "@/lib/delta";
import { env } from "@/lib/env";
import { ERROR_HINTS, hintFor } from "@/lib/errors";
import { getDict } from "@/lib/i18n";
import { serverDb } from "@/lib/server-db";
import { connectGoogleAds, connectMeta, connectSnapchat, connectSalla, connectZid, disconnectStoreAction, syncStore } from "./actions";
import { StoreCard } from "@/components/app/StoreCard";
import { loadStoreView } from "@/lib/store";
import { connectTikTok, deleteClient, disconnectTikTokAccount, generateReport, saveAlertSettings, saveMargin, saveValueSources, loadDemoData, refreshToday, saveReportSchedule, sendReportNow, syncTikTok } from "./actions";
import { saveGuardrails, saveSuggestionSettings } from "../../approvals/actions";
import { formatMoney, minorToDecimalForInput } from "@/lib/money-display";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const KPI_ORDER: MetricId[] = METRIC_ORDER;
const fill = (text: string, n: string | number | undefined) => text.replace("{n}", String(Number(n) || 0));

// Opening the page may refresh today's figures from TikTok (bounded to 8 s, then shown from storage).
export const maxDuration = 60;

export default async function ClientDashboard({
  params, searchParams,
}: { params: Promise<{ ws: string; client: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws, client } = await params;
  const q = await searchParams;
  const { lang, t, df } = await getDict();
  const access = await clientAccess(ws, client);
  if (!access.canView || !access.client) notFound();
  const { supabase, user } = access;

  // Period: a preset (?p=30d), or a custom range (?from&to); default last 30 complete days (Riyadh).
  const today = todayIn("Asia/Riyadh");
  const preset = PRESET_KEYS.includes(q.p as PresetKey) ? (q.p as PresetKey) : null;
  const custom = ISO.test(q.from ?? "") && ISO.test(q.to ?? "") && q.to! >= q.from! ? { from: q.from!, to: q.to! } : null;
  const period: Period = preset ? presetPeriod(preset, today) : custom ?? presetPeriod("30d", today);
  const activePreset = matchPreset(period, today);
  // What the figures are compared with: the period just before (default) or the same Hijri dates last year.
  const compare = parseCompare(q.cmp);
  const keepCmp: Record<string, string> = compare === "hijri_year" ? { cmp: "hy" } : {};
  const requestedMetric: ChartMetric = CHART_METRICS.includes(q.m as ChartMetric) ? (q.m as ChartMetric) : "spend";
  const base = `/w/${ws}/c/${client}`;
  const keepRange: Record<string, string> = {
    ...(activePreset ? { p: activePreset } : { from: period.from, to: period.to }), ...keepCmp,
  };
  const hourMetric: HourMetric = HOUR_METRICS.includes(q.hm as HourMetric) ? (q.hm as HourMetric) : "spend";
  const keepAll: Record<string, string> = { ...keepRange, ...(requestedMetric === "spend" ? {} : { m: requestedMetric }) };

  const [overview, { data: workspace }, { data: snapshots }, { data: tiktokRows }, { data: schedule }, { data: recentDeliveries }, { data: pendingRows }, { data: guardrails }, { data: sgSettings }, { data: unsubscribedRows }, { data: runRows }, todayView, { data: economics }, storeView] = await Promise.all([
    // Server read AFTER the RLS check above (clientAccess).
    loadOverview(serverDb(), client, period, compare),
    supabase.from("workspaces").select("name").eq("id", ws).maybeSingle(),
    supabase.from("report_snapshots").select("id, date_from, date_to, created_at, commentary_id").eq("client_id", client)
      .order("created_at", { ascending: false }).limit(6),
    supabase.from("ad_accounts").select("id, name, external_id, currency, status, platform").eq("client_id", client).in("platform", ["tiktok", "snapchat", "meta", "google_ads"]).order("created_at"),
    supabase.from("report_schedules").select("frequency, send_weekday, language, recipients").eq("client_id", client).maybeSingle(),
    supabase.from("report_deliveries").select("id, recipient, status, period_from, period_to, created_at, error_code")
      .eq("client_id", client).order("created_at", { ascending: false }).limit(5),
    supabase.from("approval_requests").select("ad_account_id, target_id, expires_at").eq("client_id", client).eq("status", "pending"),
    supabase.from("client_guardrails").select("max_daily_budget_minor, max_budget_increase_pct").eq("client_id", client).maybeSingle(),
    supabase.from("suggestion_settings")
      .select("enabled, pause_min_spend_major, high_cpa_pct, low_cpa_pct, min_conversions_for_cut, min_conversions_for_raise, step_pct")
      .eq("client_id", client).maybeSingle(),
    supabase.from("report_unsubscribes").select("email, unsubscribed_at").eq("client_id", client).order("unsubscribed_at", { ascending: false }),
    supabase.from("sync_runs").select("ad_account_id, status, started_at, finished_at, error_code")
      .eq("client_id", client).neq("kind", "intraday").order("started_at", { ascending: false }).limit(50),
    // Today so far (provisional): refreshed here when older than 10 minutes. Server read after the RLS check above.
    loadToday(serverDb(), client, { refresh: true }),
    supabase.from("client_economics").select("gross_margin_pct, value_sources").eq("client_id", client).maybeSingle(),
    loadStoreView(serverDb(), client, period),
  ]);
  const sg = sgSettings ?? {
    enabled: true, pause_min_spend_major: 300, high_cpa_pct: 150, low_cpa_pct: 70,
    min_conversions_for_cut: 3, min_conversions_for_raise: 10, step_pct: 20,
  };
  const pendingKeys = new Set((pendingRows ?? [])
    .filter((p) => !p.expires_at || new Date(p.expires_at).getTime() > Date.now())
    .map((p) => `${p.ad_account_id}:${p.target_id}`));
  const guardCurrency = overview.currency ?? tiktokRows?.[0]?.currency ?? "SAR";
  const latest = snapshots?.[0];
  const { data: commentary } = latest
    ? await supabase.from("ai_commentary").select("text_ar, text_en, source").eq("id", latest.commentary_id).maybeSingle()
    : { data: null };

  await supabase.from("audit_log").insert({
    workspace_id: ws, actor_kind: "user", actor_user_id: user.id, action: "client.viewed", entity_type: "client", entity_id: client,
  });
  // Onboarding checklist summary (ADR-049): GLIO staff only (RLS returns nothing to client viewers).
  const [{ data: onboarding }, { data: onbItems }] = access.canGenerate
    ? await Promise.all([
      supabase.from("client_onboarding").select("template, completed_at").eq("client_id", client).maybeSingle(),
      supabase.from("onboarding_items").select("status, waiting_on, blocks_launch").eq("client_id", client),
    ])
    : [{ data: null }, { data: null }];
  const onbSum = summarizeOnboarding((onbItems ?? []) as Parameters<typeof summarizeOnboarding>[0]);
  // Daily alerts (ADR-063) from the last few days; RLS returns nothing to client viewers.
  const { data: alertRows } = access.canGenerate
    ? await supabase.from("client_alerts").select("id, ad_account_id, store_connection_id, kind, date, details").eq("client_id", client)
      .gte("date", addDays(today, -3)).order("date", { ascending: false })
    : { data: null };
  // This client's alert settings (ADR-067); RLS returns nothing to client viewers.
  const { data: alertSettingsRow } = access.canGenerate
    ? await supabase.from("client_alert_settings")
      .select("disabled_kinds, spike_factor_pct, spike_min_major, break_even_days, break_even_min_spend_major, orders_min_prior")
      .eq("client_id", client).maybeSingle()
    : { data: null };
  const alertSet = (alertSettingsRow as AlertSettingsRow | null) ?? DEFAULT_ALERT_SETTINGS_ROW;
  // Only what the latest check still found (a resolved alert isn't raised again), minus kinds switched off since.
  const alerts = currentAlerts((alertRows ?? []) as Array<AlertLike & { id: string; ad_account_id: string | null; store_connection_id: string | null }>,
    { disabledKinds: () => alertSet.disabled_kinds });

  const adAccounts = (tiktokRows ?? []).filter((a) => a.external_id !== DEMO_EXTERNAL_ID);
  const tiktokAccounts = adAccounts.filter((a) => a.platform === "tiktok");
  const snapAccounts = adAccounts.filter((a) => a.platform === "snapchat");
  const metaAccounts = adAccounts.filter((a) => a.platform === "meta");
  const googleAccounts = adAccounts.filter((a) => a.platform === "google_ads");
  // Token expiry (ADR-047): credentials are server-only; read after the RLS check above (clientAccess).
  const tokenExpiry = new Map<string, string | null>(metaAccounts.length === 0 ? [] : (await serverDb().query(
    "select ad_account_id, expires_at::text as expires_at from public.ad_account_credentials where ad_account_id = any($1::uuid[])",
    [metaAccounts.map((a) => a.id)],
  )).map((r) => [r.ad_account_id as string, (r.expires_at as string | null) ?? null]));
  const syncs = accountSyncs(adAccounts, (runRows ?? []) as SyncRunRow[]);
  // A figure missing only for some days (e.g. synced before GLIO fetched it): say so, and that a sync fills it in.
  const partial = (metric: MetricId) => Boolean(fig(overview.report, metric)?.reason?.includes("for some days"));
  const someDaysMissing = (m: MetricId) =>
    fig(overview.report, m)?.status === "not_provided" && (partial(m) || (m === "roas" && partial("purchase_value")) || (m === "cpa" && partial("conversions")));
  const state = connectionState(adAccounts, syncs, overview.hasData);
  const lastSuccess = [...syncs.values()].map((s) => s.lastSucceededAt).filter((x): x is string => Boolean(x)).sort().at(-1) ?? null;
  const canSync = access.canManage && adAccounts.some((a) => a.status === "active");
  // Sync button for the empty states: syncs the period on screen.
  const syncForm = (label: string, primary: boolean) => (
    <form action={syncTikTok}>
      <input type="hidden" name="ws" value={ws} />
      <input type="hidden" name="client" value={client} />
      <input type="hidden" name="from" value={period.from} />
      <input type="hidden" name="to" value={period.to} />
      <button type="submit" className={primary ? undefined : "secondary"}>{label}</button>
    </form>
  );
  const statusLabel: Record<string, string> = { active: t.statusActive, pending: t.statusPending, disconnected: t.statusDisconnected, error: t.statusError };
  const freqLabel: Record<string, string> = { off: t.freqOff, weekly: t.freqWeekly, monthly: t.freqMonthly };
  const weekdays = [7, 1, 2, 3, 4, 5, 6] as const;
  const days = overview.daily.spend.length;

  // Tiles: the combined total when there are several channels, else the one channel.
  const { report, previousReport } = overview;
  // Last year's Hijri dates are often not synced yet: then show no change at all rather than a jump that is
  // really missing data (like reports, ADR-051). Server read after the RLS check above (clientAccess).
  const compareReady = compare === "previous" || await previousPeriodSynced(serverDb(), client, overview.previous);
  const scope = report.figures.some((f) => f.scope === "total") ? "total" : report.channels[0]?.scope;
  const fig = (r: typeof report, m: MetricId): Figure | undefined => r.figures.find((f) => f.scope === scope && f.metric === m);
  // Break-even ROAS (ADR-035): from the client's gross margin, if set.
  const marginBp = marginToBasisPoints(economics?.gross_margin_pct as string | number | null | undefined);
  const roasFig = fig(overview.report, "roas");
  const roasParts = roasFig?.status === "value" && roasFig.value?.kind === "ratio"
    ? { value: BigInt(roasFig.value.numerator), spend: BigInt(roasFig.value.denominator) } : null;
  const roasStanding = marginBp && roasParts ? standing(roasParts.value, roasParts.spend, marginBp) : null;
  const breakEvenText = marginBp ? breakEvenRoas(marginBp) : null;
  const profit = marginBp && roasParts && overview.currency ? profitAfterAds(roasParts.value, roasParts.spend, marginBp) : null;
  const recon = report.channels.map((c) => c.reconciliation);
  const reconState = recon.includes("drift") ? "drift" : recon.length === 0 ? null : recon.every((r) => r === "ok") ? "ok" : "other";

  // Spend can't be charted across different currencies: then the first other metric is shown.
  const metricTabs = CHART_METRICS.filter((m) => m !== "spend" || overview.currency);
  const metric: ChartMetric = metricTabs.includes(requestedMetric) ? requestedMetric : metricTabs[0]!;

  // Chart series for the chosen metric. Money is plotted in major units; tooltips show the exact text.
  const digits = overview.currency ? minorUnitDigits(overview.currency) : 0;
  const points = overview.daily[metric].map((p) => ({
    date: p.date,
    value: p.value === null ? null : metric === "spend" ? Number(p.value) / 10 ** digits : Number(p.value),
    label: p.display ? p.display[lang] : null,
  }));

  const notices = (
    <>
      {q.e === "forbidden" && <p className="notice error" role="alert">{t.notAllowed}</p>}
      {q.e === "delete_confirm" && <p className="notice error" role="alert">{t.deleteClientConfirmError}</p>}
      {q.e === "delete" && (
        <p className="notice error" role="alert">{t.deleteClientError} {q.code && <code className="num">({q.code})</code>}</p>
      )}
      {q.e === "period" && <p className="notice error" role="alert">{t.periodError}</p>}
      {q.e === "period_future" && <p className="notice error" role="alert">{t.periodFutureError}</p>}
      {q.e === "recipients" && <p className="notice error" role="alert">{t.emailRecipientsError}</p>}
      {(q.e === "report" || q.e === "demo" || q.e === "tiktok" || q.e === "sync" || q.e === "email" || q.e === "store" || q.e === "snapchat" || q.e === "meta" || q.e === "google") && (
        <p className="notice error" role="alert">
          {{ report: t.reportError, demo: t.demoError, tiktok: t.tiktokError, sync: t.syncError, email: t.emailError, store: t.storeError, snapchat: t.snapchatError, meta: t.metaError, google: t.googleError }[q.e]}{" "}
          {hintFor(q.code, lang)}{" "}
          {q.code && <code className="num">({q.code})</code>}
        </p>
      )}
      {q.tt === "connected" && (
        <p className={q.s && q.s !== "ok" && q.s !== "none" ? "notice warn" : "notice"} role="status">
          {fill(q.pl === "snapchat" ? t.snapchatConnected : q.pl === "meta" ? t.metaConnected : q.pl === "google_ads" ? t.googleConnected : t.tiktokConnected, q.n)} {Number(q.c) > 0 && fill(t.tiktokConflicts, q.c)}{" "}
          {q.s === "ok" && t.tiktokFirstSyncOk}
          {q.s && q.s !== "ok" && q.s !== "none" && (
            <>
              {t.tiktokFirstSyncFailed} {hintFor(q.s, lang)} <code className="num">({q.s})</code>
            </>
          )}
        </p>
      )}
      {q.tt === "synced" && <p className="notice" role="status">{t.tiktokSynced}</p>}
      {q.st === "connected" && !q.sr && <p className="notice" role="status">{t.storeConnected}</p>}
      {q.st === "synced" && !q.sr && <p className="notice" role="status">{t.storeSynced}</p>}
      {(q.st === "connected" || q.st === "synced") && q.sr && (
        <p className="notice warn" role="status">
          {t.storePartialSync.replace("{n}", String(Number(q.sd) || 0)).replace("{m}", String(Number(q.sr) || 0))}
        </p>
      )}
      {q.st === "disconnected" && <p className="notice" role="status">{t.storeDisconnected}</p>}
      {q.tt === "cancelled" && <p className="notice" role="status">{t.tiktokConnectCancelled}</p>}
      {q.pm === "saved" && <p className="notice" role="status">{t.marginSaved}</p>}
      {q.pm === "sources" && <p className="notice" role="status">{t.valueSourcesSaved}</p>}
      {q.e === "sources" && <p className="notice error" role="alert">{t.valueSourcesError}</p>}
      {q.e === "margin" && <p className="notice error" role="alert">{t.marginError}</p>}
      {q.as === "saved" && <p className="notice" role="status">{t.alertSettingsSaved}</p>}
      {q.e === "alert_settings" && <p className="notice error" role="alert">{t.alertSettingsInvalid}</p>}
      {q.tt === "disconnected" && (
        <p className={q.r === "failed" ? "notice warn" : "notice"} role="status">
          {t.tiktokDisconnected}{" "}
          {q.r === "revoked" ? t.tiktokRevoked : q.r === "kept" ? t.tiktokTokenShared : q.r === "failed" ? t.tiktokRevokeFailed : null}
          {Number(q.x) > 0 && <> {fill(t.tiktokRequestsExpired, q.x)}</>}
        </p>
      )}
      {q.ap === "requested" && (
        <p className="notice" role="status">{t.apResult_requested} <a href={`/w/${ws}/approvals`}>{t.navApprovals}</a></p>
      )}
      {q.ap === "guardrails" && <p className="notice" role="status">{t.guardrailsSaved}</p>}
      {q.ap === "sg_settings" && <p className="notice" role="status">{t.sgSettingsSaved}</p>}
      {q.e === "sg_settings" && <p className="notice error" role="alert">{t.sgSettingsInvalid}</p>}
      {q.e === "budget" && <p className="notice error" role="alert">{t.budgetInvalid}</p>}
      {q.e === "approval" && (
        <p className="notice error" role="alert">
          {t.apError} {q.code && ERROR_HINTS[q.code] ? ERROR_HINTS[q.code]![lang] : null} {q.code && <code className="num">({q.code})</code>}
        </p>
      )}
      {q.mail === "saved" && <p className="notice" role="status">{t.emailSaved}</p>}
      {q.mail === "sent" && (
        <p className={Number(q.f) > 0 ? "notice warn" : "notice"} role="status">
          {fill(t.emailSent, q.n)} {Number(q.f) > 0 && fill(t.emailFailed, q.f)} {Number(q.u) > 0 && fill(t.emailSkippedUnsub, q.u)}{" "}
          {Number(q.f) > 0 && q.code && ERROR_HINTS[q.code] ? ERROR_HINTS[q.code]![lang] : null}
        </p>
      )}
    </>
  );

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ href: "/app", label: t.workspaces }, { href: `/w/${ws}`, label: workspace?.name ?? t.clients }]}
        title={access.client.name}
        subtitle={
          <>
            <span className="num">{df.period(period.from, period.to)}</span>
            {reconState && (
              <span className={`badge ${reconState === "ok" ? "ok" : reconState === "drift" ? "drift" : "other"}`}>
                {reconState === "ok" ? t.reconOk : reconState === "drift" ? t.reconDrift : t.reconUnchecked}
              </span>
            )}
          </>
        }
        actions={access.canGenerate && (
          <form className="header-actions" action={generateReport}>
            <input type="hidden" name="ws" value={ws} />
            <input type="hidden" name="client" value={client} />
            <input type="hidden" name="from" value={period.from} />
            <input type="hidden" name="to" value={period.to} />
            <input type="hidden" name="compare" value={compare} />
            {canSync && (
              <button className="secondary" type="submit" formAction={syncTikTok}>{snapAccounts.length > 0 ? t.adSync : t.tiktokSync}</button>
            )}
            {env.demoMode() && access.canManage && (
              <button className="secondary" type="submit" formAction={loadDemoData} title={t.demoNote}>{t.demoData}</button>
            )}
            {/* Only offered once the client has report recipients (else it can only fail with NO_RECIPIENTS). */}
            {access.canManage && ((schedule?.recipients as string[] | undefined)?.length ?? 0) > 0 && (
              <button className="secondary" type="submit" formAction={sendReportNow}>{t.emailSendNow}</button>
            )}
            <button type="submit">{t.generateReport}</button>
          </form>
        )}
      />
      {notices}

      {access.canGenerate && ((onboarding && !onboarding.completed_at) || (!onboarding && access.canManage && adAccounts.length === 0)) && (
        <section id="onboarding" className="card stack" aria-labelledby="onboarding-h">
          <div className="card-head">
            <h2 id="onboarding-h">{t.onbCardTitle}</h2>
            {onboarding && (
              <span className={`badge ${onbSum.open === 0 ? "ok" : "drift"}`}>
                {t.onbProgress.replace("{v}", String(onbSum.verified)).replace("{t}", String(onbSum.total))}
              </span>
            )}
          </div>
          {onboarding ? (
            <p>
              {onbSum.blockingLaunch > 0 && <><strong>{t.onbBlocking.replace("{n}", String(onbSum.blockingLaunch))}</strong> · </>}
              {t.onbWaitingSummary.replace(/\{(\w+)\}/g, (_, k: string) => String(onbSum.waiting[k as keyof typeof onbSum.waiting] ?? 0))}
            </p>
          ) : (
            <p className="muted">{t.onbNone}</p>
          )}
          <div className="row-actions">
            <a className={onboarding ? "button secondary" : "button"} href={`${base}/onboarding`}>{onboarding ? t.onbOpen : t.onbStart}</a>
          </div>
        </section>
      )}
      {alerts.length > 0 && (
        <section id="alerts" className="card stack alerts-card" aria-labelledby="alerts-h">
          <div className="card-head">
            <h2 id="alerts-h">{t.alertsTitle}</h2>
            <span className="badge drift">{t.alertsCount.replace("{n}", String(alerts.length))}</span>
          </div>
          <p className="muted fine-print">{t.alertsIntro}</p>
          <ul className="alert-list">
            {alerts.map((a) => {
              // An ad account, or the client's store (ADR-064).
              const acct = adAccounts.find((x) => x.id === a.ad_account_id);
              const store = a.store_connection_id && storeView?.connection.id === a.store_connection_id ? storeView.connection : null;
              const platform = acct?.platform ?? store?.platform ?? "";
              const name = acct ? acct.name ?? acct.external_id : store ? store.name ?? store.externalStoreId : "";
              return (
                <li key={a.id} className={`alert-item alert-${a.kind}`}>
                  <div className="alert-head">
                    <strong>{alertTitle(a.kind, t)}</strong>
                    <span className="muted"> · {SCOPE_LABELS[platform]?.[lang] ?? platform} · <bdi>{name}</bdi></span>
                  </div>
                  <p>{isolateNumbers(alertLine(a, lang, t, df.day, df.dt))}</p>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {todayView && (
        <TodayPanel view={todayView} metric={hourMetric} lang={lang} t={t}
          hrefFor={(m) => `${base}?${new URLSearchParams({ ...keepAll, ...(m === "spend" ? {} : { hm: m }) })}#today`}
          refresh={{ action: refreshToday, fields: { ws, client, back: `${base}?${new URLSearchParams({ ...keepAll, ...(hourMetric === "spend" ? {} : { hm: hourMetric }) })}` } }} />
      )}

      <DateRange
        basePath={base}
        period={period}
        active={activePreset}
        keep={{ ...(metric === "spend" ? {} : { m: metric }), ...keepCmp }}
        labels={{ "7d": t.p7d, "14d": t.p14d, "30d": t.p30d, "90d": t.p90d, mtd: t.pmtd, lastm: t.plastm, custom: t.customRange, from: t.from, to: t.to, apply: t.apply }}
      />
      <CompareBar
        basePath={base}
        compare={compare}
        keep={{ ...keepRange, ...(metric === "spend" ? {} : { m: metric }) }}
        labels={{ compareWith: t.compareWith, previous: t.comparePrevious, hijriYear: t.compareHijriYear }}
      />
      {compare === "hijri_year" && (
        <div className={compareReady ? "notice" : "notice warn"} role="status">
          {(() => {
            // "{period}" with the Gregorian dates isolated left-to-right, and always the Hijri dates (that's what it means).
            const [before, after] = (compareReady ? t.compareHijriShowing : t.compareHijriNotSynced).split("{period}");
            const h = hijriPeriod(overview.previous.from, overview.previous.to, lang);
            return <>{before}{df.cal === "hijri" ? h : <><span className="num">{`${overview.previous.from} → ${overview.previous.to}`}</span> ({h})</>}{after}</>;
          })()}
          {daysInclusive(period.from, period.to) !== daysInclusive(overview.previous.from, overview.previous.to) && ` ${t.compareDaysDiffer
            .replace("{a}", String(daysInclusive(period.from, period.to))).replace("{b}", String(daysInclusive(overview.previous.from, overview.previous.to)))}`}
          {!compareReady && canSync && (
            <form action={syncTikTok} className="inline-form">
              <input type="hidden" name="ws" value={ws} />
              <input type="hidden" name="client" value={client} />
              <input type="hidden" name="from" value={overview.previous.from} />
              <input type="hidden" name="to" value={overview.previous.to} />
              <input type="hidden" name="back" value={`${base}?${new URLSearchParams(keepAll)}`} />
              <button type="submit" className="secondary">{t.compareSyncThat}</button>
            </form>
          )}
        </div>
      )}

      {state === "no_account" && (
        <section className="empty-state">
          <h2>{t.noDataPeriod}</h2>
          <p className="muted">{t.noDataHintConnect}{env.demoMode() ? ` ${t.noDataHintDemo}` : ""}</p>
          {access.canManage && (
            <div className="empty-actions">
              {env.tiktokConfigured() && (
                <form action={connectTikTok}>
                  <input type="hidden" name="ws" value={ws} />
                  <input type="hidden" name="client" value={client} />
                  <button type="submit">{t.tiktokConnect}</button>
                </form>
              )}
              {env.snapchatConfigured() && (
                <form action={connectSnapchat}>
                  <input type="hidden" name="ws" value={ws} />
                  <input type="hidden" name="client" value={client} />
                  <button type="submit" className={env.tiktokConfigured() ? "secondary" : undefined}>{t.snapchatConnect}</button>
                </form>
              )}
              {env.metaConfigured() && (
                <form action={connectMeta}>
                  <input type="hidden" name="ws" value={ws} />
                  <input type="hidden" name="client" value={client} />
                  <button type="submit" className={env.tiktokConfigured() || env.snapchatConfigured() ? "secondary" : undefined}>{t.metaConnect}</button>
                </form>
              )}
              {env.googleAdsConfigured() && (
                <form action={connectGoogleAds}>
                  <input type="hidden" name="ws" value={ws} />
                  <input type="hidden" name="client" value={client} />
                  <button type="submit" className={env.tiktokConfigured() || env.snapchatConfigured() || env.metaConfigured() ? "secondary" : undefined}>{t.googleConnect}</button>
                </form>
              )}
              {env.demoMode() && (
                <form action={loadDemoData}>
                  <input type="hidden" name="ws" value={ws} />
                  <input type="hidden" name="client" value={client} />
                  <input type="hidden" name="from" value={period.from} />
                  <input type="hidden" name="to" value={period.to} />
                  <button type="submit" className={env.tiktokConfigured() ? "secondary" : undefined}>{t.demoData}</button>
                </form>
              )}
            </div>
          )}
        </section>
      )}
      {state === "never_synced" && (
        <section className="empty-state">
          <h2>{t.neverSyncedTitle}</h2>
          <p className="muted">{t.neverSyncedHint}</p>
          {canSync && <div className="empty-actions">{syncForm(t.syncThisPeriod, true)}</div>}
        </section>
      )}
      {state === "no_activity" && (
        <section className="empty-state">
          <h2>{t.noActivityTitle}</h2>
          <p className="muted">
            {t.noActivityHint}{" "}
            {lastSuccess && <>{t.lastSynced} <span className="num">{df.dt(lastSuccess)}</span>.</>}
          </p>
          {canSync && <div className="empty-actions">{syncForm(t.syncThisPeriod, false)}</div>}
        </section>
      )}

      <section className="kpi-grid" aria-label={t.overview}>
        {KPI_ORDER.map((m) => (
          <Kpi
            key={m}
            label={metricLabel(m, lang, report.valueSources)}
            figure={fig(report, m)}
            delta={compareReady ? figureDelta(fig(report, m), fig(previousReport, m)) : null}
            lang={lang}
            comparedTo={compare === "hijri_year" ? t.vsHijriYear : fill(t.vsPrevious, days)}
            missingLabel={!overview.hasData ? t.noDataDay : fig(report, m)?.status === "not_applicable" ? t.notApplicable
              : someDaysMissing(m) ? t.notProvidedSomeDays : t.notProvided}
            note={m === "roas" && breakEvenText && roasStanding ? {
              text: `${t.breakEven} ${breakEvenText} · ${roasStanding === "below" ? t.belowBreakEven : t.aboveBreakEven}`,
              tone: roasStanding === "below" ? "bad" : "good",
            } : null}
          />
        ))}
      </section>

      {overview.hasData && (<>
      <section className="card chart-card" aria-labelledby="trend-h">
        <div className="card-head">
          <h2 id="trend-h">{t.trendTitle}</h2>
          <nav className="tabs" aria-label={t.trendTitle}>
            {metricTabs.map((m) => (
              <a key={m} href={`${base}?${new URLSearchParams({ ...keepRange, ...(m === "spend" ? {} : { m }) })}`}
                 className={m === metric ? "tab active" : "tab"} aria-current={m === metric ? "true" : undefined}>
                {METRIC_LABELS[m][lang]}
              </a>
            ))}
          </nav>
        </div>
        <TrendChart
          points={points}
          lang={lang}
          title={`${METRIC_LABELS[metric][lang]} · ${df.period(period.from, period.to)}`}
          noDataLabel={t.noDataDay}
          unit={metric === "spend" && overview.currency ? (lang === "ar" ? "ر.س" : overview.currency) : ""}
        />
        <details className="table-toggle">
          <summary>{t.showTable}</summary>
          <div className="table-wrap">
            <table className="data-table compact">
              <thead><tr><th scope="col">{t.date}</th><th scope="col" className="n">{METRIC_LABELS[metric][lang]}</th></tr></thead>
              <tbody>
                {overview.daily[metric].map((p) => (
                  <tr key={p.date}>
                    <td><span className="num">{p.date}</span> <span className="muted">· {shortDate(p.date, lang)}{df.hijri(p.date) && <> · {df.hijri(p.date)}</>}</span></td>
                    <td className="n">{p.display ? <span className="num">{p.display[lang]}</span> : <span className="muted">{t.noDataDay}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
        <p className="fine-print">{t.liveNote}</p>
      </section>

      <section id="campaigns" className="card" aria-labelledby="campaigns-h">
        <div className="card-head"><h2 id="campaigns-h">{t.campaigns}</h2></div>
        <CampaignTable
          rows={overview.campaigns}
          lang={lang}
          labels={{
            campaign: t.campaign, spend: METRIC_LABELS.spend[lang], share: t.shareOfSpend, impressions: METRIC_LABELS.impressions[lang],
            clicks: METRIC_LABELS.clicks[lang], ctr: METRIC_LABELS.ctr[lang], conversions: METRIC_LABELS.conversions[lang],
            cpa: METRIC_LABELS.cpa[lang], purchaseValue: METRIC_LABELS.purchase_value[lang], roas: t.roasShort, none: t.noCampaigns,
          }}
          propose={access.canGenerate ? {
            ws, client, pending: pendingKeys,
            labels: {
              actions: t.actions, propose: t.proposeShort, pause: t.proposePause, enable: t.proposeEnable, budget: t.proposeBudget,
              newBudget: t.newDailyBudget, reason: t.reasonPlaceholder, pending: t.pendingBadge,
            },
          } : undefined}
          breakEven={marginBp ? { marginBp, above: t.aboveBreakEven, below: t.belowBreakEven } : null}
        />
      </section>
      </>)}

      <div className="grid-2">
        <section className="card stack" aria-labelledby="reports-h">
          <div className="card-head"><h2 id="reports-h">{t.reportActions}</h2></div>
          {latest && commentary ? (
            <>
              <div className="report-latest">
                <div className="muted">{t.latestReport} · <span className="num">{latest.date_from} → {latest.date_to}</span></div>
                <p className="commentary clamp">{isolateNumbers(lang === "ar" ? commentary.text_ar : commentary.text_en)}</p>
                <a className="button" href={`${base}/r/${latest.id}`}>{t.viewReport}</a>
              </div>
              {snapshots && snapshots.length > 1 && (
                <ul className="list">
                  {snapshots.slice(1).map((s) => (
                    <li key={s.id}>
                      <a href={`${base}/r/${s.id}`}><span className="num">{s.date_from} → {s.date_to}</span></a>
                      <span className="muted"> · {t.createdAt} <span className="num">{df.dt(s.created_at)}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p className="muted">{t.noReports}</p>
          )}
        </section>

        <section className="card stack" aria-labelledby="tiktok-h">
          <div className="card-head"><h2 id="tiktok-h">{t.tiktokTitle}</h2></div>
          {tiktokAccounts.length > 0 ? (
            <ul className="list">
              {tiktokAccounts.map((a) => (
                <li key={a.id} className="account-row">
                  <span>
                    <span className="campaign-name">{a.name ?? a.external_id}</span>
                    <span className="campaign-id" dir="ltr">{a.external_id}{a.currency ? ` · ${a.currency}` : ""}</span>
                  </span>
                  <span className="account-sync">
                    <span className={`badge ${a.status === "active" ? "ok" : a.status === "error" ? "drift" : "other"}`}>{statusLabel[a.status] ?? a.status}</span>
                    <AccountSyncLine sync={syncs.get(a.id)} t={t} lang={lang} df={df} />
                    {access.canManage && a.status === "active" && (
                      <details className="row-menu disconnect-menu">
                        <summary className="link-button">{t.tiktokDisconnect}</summary>
                        <form className="row-menu-panel stack" action={disconnectTikTokAccount}>
                          <input type="hidden" name="ws" value={ws} />
                          <input type="hidden" name="client" value={client} />
                          <input type="hidden" name="account" value={a.id} />
                          <p className="small">{t.tiktokDisconnectExplain}</p>
                          <button type="submit" className="secondary danger">{t.tiktokDisconnectConfirm}</button>
                        </form>
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t.tiktokNone}</p>
          )}
          {access.canManage && (env.tiktokConfigured() ? (
            <form action={connectTikTok}>
              <input type="hidden" name="ws" value={ws} />
              <input type="hidden" name="client" value={client} />
              <button type="submit" className={tiktokAccounts.length > 0 ? "secondary" : undefined}>
                {tiktokAccounts.length > 0 ? t.tiktokReconnect : t.tiktokConnect}
              </button>
            </form>
          ) : (
            <p className="notice">{t.tiktokPending}</p>
          ))}
        </section>
      </div>

      {(snapAccounts.length > 0 || (access.canManage && env.snapchatConfigured())) && (
        <section id="snapchat" className="card stack" aria-labelledby="snapchat-h">
          <div className="card-head"><h2 id="snapchat-h">{t.snapchatTitle}</h2></div>
          {snapAccounts.length > 0 ? (
            <ul className="list">
              {snapAccounts.map((a) => (
                <li key={a.id} className="account-row">
                  <span>
                    <span className="campaign-name">{a.name ?? a.external_id}</span>
                    <span className="campaign-id" dir="ltr">{a.external_id}{a.currency ? ` · ${a.currency}` : ""}</span>
                  </span>
                  <span className="account-sync">
                    <span className={`badge ${a.status === "active" ? "ok" : a.status === "error" ? "drift" : "other"}`}>{statusLabel[a.status] ?? a.status}</span>
                    <AccountSyncLine sync={syncs.get(a.id)} t={t} lang={lang} df={df} />
                    {access.canManage && a.status === "active" && (
                      <details className="row-menu disconnect-menu">
                        <summary className="link-button">{t.tiktokDisconnect}</summary>
                        <form className="row-menu-panel stack" action={disconnectTikTokAccount}>
                          <input type="hidden" name="ws" value={ws} />
                          <input type="hidden" name="client" value={client} />
                          <input type="hidden" name="account" value={a.id} />
                          <p className="small">{t.snapchatDisconnectExplain}</p>
                          <button type="submit" className="secondary danger">{t.tiktokDisconnectConfirm}</button>
                        </form>
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t.snapchatNone}</p>
          )}
          <p className="fine-print">{t.snapchatReadOnly}</p>
          {access.canManage && env.snapchatConfigured() && (
            <form action={connectSnapchat}>
              <input type="hidden" name="ws" value={ws} />
              <input type="hidden" name="client" value={client} />
              <button type="submit" className={snapAccounts.length > 0 ? "secondary" : undefined}>
                {snapAccounts.length > 0 ? t.snapchatReconnect : t.snapchatConnect}
              </button>
            </form>
          )}
        </section>
      )}

      {(metaAccounts.length > 0 || (access.canManage && env.metaConfigured())) && (
        <section id="meta" className="card stack" aria-labelledby="meta-h">
          <div className="card-head"><h2 id="meta-h">{t.metaTitle}</h2></div>
          {metaAccounts.length > 0 ? (
            <ul className="list">
              {metaAccounts.map((a) => (
                <li key={a.id} className="account-row">
                  <span>
                    <span className="campaign-name">{a.name ?? a.external_id}</span>
                    <span className="campaign-id" dir="ltr">{a.external_id}{a.currency ? ` · ${a.currency}` : ""}</span>
                  </span>
                  <span className="account-sync">
                    <span className={`badge ${a.status === "active" ? "ok" : a.status === "error" ? "drift" : "other"}`}>{statusLabel[a.status] ?? a.status}</span>
                    <AccountSyncLine sync={syncs.get(a.id)} t={t} lang={lang} df={df} />
                    {a.status === "active" && tokenExpiry.has(a.id) && <TokenExpiryLine expiresAt={tokenExpiry.get(a.id) ?? null} t={t} df={df} />}
                    {access.canManage && a.status === "active" && (
                      <details className="row-menu disconnect-menu">
                        <summary className="link-button">{t.tiktokDisconnect}</summary>
                        <form className="row-menu-panel stack" action={disconnectTikTokAccount}>
                          <input type="hidden" name="ws" value={ws} />
                          <input type="hidden" name="client" value={client} />
                          <input type="hidden" name="account" value={a.id} />
                          <p className="small">{t.metaDisconnectExplain}</p>
                          <button type="submit" className="secondary danger">{t.tiktokDisconnectConfirm}</button>
                        </form>
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t.metaNone}</p>
          )}
          <p className="fine-print">{t.metaReadOnly}</p>
          {access.canManage && env.metaConfigured() && (
            <form action={connectMeta}>
              <input type="hidden" name="ws" value={ws} />
              <input type="hidden" name="client" value={client} />
              <button type="submit" className={metaAccounts.length > 0 ? "secondary" : undefined}>
                {metaAccounts.length > 0 ? t.metaReconnect : t.metaConnect}
              </button>
            </form>
          )}
        </section>
      )}

      {(googleAccounts.length > 0 || (access.canManage && env.googleAdsConfigured())) && (
        <section id="google_ads" className="card stack" aria-labelledby="google-h">
          <div className="card-head"><h2 id="google-h">{t.googleTitle}</h2></div>
          {googleAccounts.length > 0 ? (
            <ul className="list">
              {googleAccounts.map((a) => (
                <li key={a.id} className="account-row">
                  <span>
                    <span className="campaign-name">{a.name ?? a.external_id}</span>
                    <span className="campaign-id" dir="ltr">{a.external_id}{a.currency ? ` · ${a.currency}` : ""}</span>
                  </span>
                  <span className="account-sync">
                    <span className={`badge ${a.status === "active" ? "ok" : a.status === "error" ? "drift" : "other"}`}>{statusLabel[a.status] ?? a.status}</span>
                    <AccountSyncLine sync={syncs.get(a.id)} t={t} lang={lang} df={df} />
                    {access.canManage && a.status === "active" && (
                      <details className="row-menu disconnect-menu">
                        <summary className="link-button">{t.tiktokDisconnect}</summary>
                        <form className="row-menu-panel stack" action={disconnectTikTokAccount}>
                          <input type="hidden" name="ws" value={ws} />
                          <input type="hidden" name="client" value={client} />
                          <input type="hidden" name="account" value={a.id} />
                          <p className="small">{t.googleDisconnectExplain}</p>
                          <button type="submit" className="secondary danger">{t.tiktokDisconnectConfirm}</button>
                        </form>
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t.googleNone}</p>
          )}
          <p className="fine-print">{t.googleReadOnly}</p>
          {access.canManage && env.googleAdsConfigured() && (
            <form action={connectGoogleAds}>
              <input type="hidden" name="ws" value={ws} />
              <input type="hidden" name="client" value={client} />
              <button type="submit" className={googleAccounts.length > 0 ? "secondary" : undefined}>
                {googleAccounts.length > 0 ? t.googleReconnect : t.googleConnect}
              </button>
            </form>
          )}
        </section>
      )}

      {(storeView || (access.canManage && (env.zidConfigured() || env.zidMarketConfigured() || env.sallaConfigured()))) && (
        <StoreCard
          view={storeView} t={t} lang={lang} ws={ws} client={client} period={period} canManage={access.canManage} dt={df.dt}
          actions={{
            connect: env.zidConfigured() || env.zidMarketConfigured() ? connectZid : undefined, connectSalla: env.sallaConfigured() ? connectSalla : undefined,
            sync: syncStore, disconnect: disconnectStoreAction,
          }}
        />
      )}

      <section id="profit" className="card stack" aria-labelledby="profit-h">
        <div className="card-head"><h2 id="profit-h">{t.profitTitle}</h2></div>
        <p className="muted">{t.profitIntro}</p>
        {marginBp && breakEvenText ? (
          <div className="profit-grid">
            <div className="today-tile"><div className="kpi-label">{t.grossMargin}</div>
              <div className="today-value"><span className="num">{String(economics!.gross_margin_pct).replace(/\.00$/, "")}%</span></div></div>
            <div className="today-tile"><div className="kpi-label">{t.breakEvenRoas}</div>
              <div className="today-value"><span className="num">{breakEvenText}</span></div></div>
            <div className="today-tile"><div className="kpi-label">{t.yourRoas}</div>
              <div className={`today-value ${roasStanding === "below" ? "bad" : ""}`}>
                {roasFig?.display ? <span className="num">{roasFig.display[lang]}</span> : <span className="muted">—</span>}
              </div></div>
            <div className="today-tile"><div className="kpi-label">{t.profitAfterAds}</div>
              <div className={`today-value ${profit !== null && profit < 0n ? "bad" : ""}`}>
                {profit !== null && overview.currency ? <span className="num">{formatMoney(String(profit), overview.currency, lang)}</span> : <span className="muted">—</span>}
              </div></div>
          </div>
        ) : (
          <p className="notice">{t.profitNotSet}</p>
        )}
        {marginBp && <p className="fine-print">{t.profitNote}</p>}
        {access.canManage && (
          <form action={saveValueSources} className="sources-form">
            <input type="hidden" name="ws" value={ws} />
            <input type="hidden" name="client" value={client} />
            <fieldset>
              <legend>{t.valueSourcesTitle}</legend>
              {(["website", "app", "shop"] as const).map((s) => (
                <label key={s} className="check">
                  <input type="checkbox" name="source" value={s}
                    defaultChecked={((economics?.value_sources as string[] | undefined) ?? ["website"]).includes(s)} />
                  {{ website: t.sourceWebsite, app: t.sourceApp, shop: t.sourceShop }[s]}
                </label>
              ))}
            </fieldset>
            <p className="fine-print">{t.valueSourcesHint}</p>
            <button type="submit" className="secondary">{t.save}</button>
          </form>
        )}
        {access.canManage && (
          <form action={saveMargin} className="profit-form">
            <input type="hidden" name="ws" value={ws} />
            <input type="hidden" name="client" value={client} />
            <div>
              <label htmlFor="margin">{t.grossMarginInput}</label>
              <input id="margin" name="margin" inputMode="decimal" dir="ltr" required placeholder="40"
                defaultValue={economics?.gross_margin_pct != null ? String(economics.gross_margin_pct).replace(/\.00$/, "") : ""} />
            </div>
            <button type="submit" className="secondary">{t.save}</button>
          </form>
        )}
      </section>

      <section id="guardrails" className="card stack" aria-labelledby="guardrails-h">
        <div className="card-head">
          <h2 id="guardrails-h">{t.guardrailsTitle}</h2>
          <span className="muted">{access.role === "owner" ? t.guardrailsSub : t.ownerOnly}</span>
        </div>
        {access.role === "owner" ? (
          <form className="guardrails-form" action={saveGuardrails}>
            <input type="hidden" name="ws" value={ws} />
            <input type="hidden" name="client" value={client} />
            <input type="hidden" name="currency" value={guardCurrency} />
            <div>
              <label htmlFor="max_daily_budget">{t.maxDailyBudget} <span className="muted">({guardCurrency})</span></label>
              <input id="max_daily_budget" name="max_daily_budget" inputMode="decimal" dir="ltr" placeholder={t.noLimit}
                defaultValue={guardrails?.max_daily_budget_minor ? minorToDecimalForInput(String(guardrails.max_daily_budget_minor), guardCurrency) : ""} />
            </div>
            <div>
              <label htmlFor="max_increase_pct">{t.maxIncrease}</label>
              <input id="max_increase_pct" name="max_increase_pct" type="number" min={1} max={1000} dir="ltr"
                defaultValue={guardrails?.max_budget_increase_pct ?? 50} />
            </div>
            <button type="submit">{t.save}</button>
          </form>
        ) : (
          <dl className="kv">
            <dt>{t.maxDailyBudget}</dt>
            <dd>{guardrails?.max_daily_budget_minor ? <span className="num">{formatMoney(String(guardrails.max_daily_budget_minor), guardCurrency, lang)}</span> : t.noLimit}</dd>
            <dt>{t.maxIncrease}</dt>
            <dd><span className="num">{guardrails?.max_budget_increase_pct ?? 50}%</span></dd>
          </dl>
        )}
      </section>

      <section id="suggestions" className="card stack" aria-labelledby="sg-h">
        <div className="card-head">
          <h2 id="sg-h">✦ {t.sgSettingsTitle}</h2>
          <span className={`badge ${sg.enabled ? "ok" : "other"}`}>{sg.enabled ? t.sgOn : t.sgOff}</span>
        </div>
        <p className="muted" style={{ margin: 0 }}>{t.sgSettingsSub}</p>
        {marginBp && breakEvenText && (
          <p className="notice" role="status" style={{ margin: 0 }}>{t.sgRoasMode.replace("{be}", breakEvenText)}</p>
        )}
        {access.canManage ? (
          <form className="sg-form" action={saveSuggestionSettings}>
            <input type="hidden" name="ws" value={ws} />
            <input type="hidden" name="client" value={client} />
            <label className="sg-toggle"><input type="checkbox" name="enabled" defaultChecked={sg.enabled} /> {t.sgEnabled}</label>
            <div className="sg-grid">
              <div>
                <label htmlFor="sg-pause">{t.sgPauseLabel} <span className="muted">({guardCurrency})</span></label>
                <input id="sg-pause" name="pause_min_spend_major" type="number" min={10} max={1000000} dir="ltr" defaultValue={sg.pause_min_spend_major} />
              </div>
              <div>
                <label htmlFor="sg-high">{t.sgHighLabel}</label>
                <input id="sg-high" name="high_cpa_pct" type="number" min={110} max={500} dir="ltr" defaultValue={sg.high_cpa_pct} />
              </div>
              <div>
                <label htmlFor="sg-low">{t.sgLowLabel}</label>
                <input id="sg-low" name="low_cpa_pct" type="number" min={10} max={95} dir="ltr" defaultValue={sg.low_cpa_pct} />
              </div>
              <div>
                <label htmlFor="sg-step">{t.sgStepLabel}</label>
                <input id="sg-step" name="step_pct" type="number" min={5} max={50} dir="ltr" defaultValue={sg.step_pct} />
              </div>
              <div>
                <label htmlFor="sg-mincut">{t.sgMinCutLabel}</label>
                <input id="sg-mincut" name="min_conversions_for_cut" type="number" min={1} max={1000} dir="ltr" defaultValue={sg.min_conversions_for_cut} />
              </div>
              <div>
                <label htmlFor="sg-minraise">{t.sgMinRaiseLabel}</label>
                <input id="sg-minraise" name="min_conversions_for_raise" type="number" min={1} max={1000} dir="ltr" defaultValue={sg.min_conversions_for_raise} />
              </div>
            </div>
            <div><button type="submit">{t.save}</button></div>
          </form>
        ) : (
          <dl className="kv">
            <dt>{t.sgPauseLabel}</dt><dd><span className="num">{sg.pause_min_spend_major}</span> {guardCurrency}</dd>
            <dt>{t.sgHighLabel}</dt><dd><span className="num">{sg.high_cpa_pct}%</span></dd>
            <dt>{t.sgLowLabel}</dt><dd><span className="num">{sg.low_cpa_pct}%</span></dd>
            <dt>{t.sgStepLabel}</dt><dd><span className="num">{sg.step_pct}%</span></dd>
            <dt>{t.sgMinCutLabel}</dt><dd><span className="num">{sg.min_conversions_for_cut}</span></dd>
            <dt>{t.sgMinRaiseLabel}</dt><dd><span className="num">{sg.min_conversions_for_raise}</span></dd>
          </dl>
        )}
      </section>

      {access.canGenerate && (
        <section id="alert-settings" className="card stack" aria-labelledby="as-h">
          <div className="card-head">
            <h2 id="as-h">{t.alertSettingsTitle}</h2>
            <span className="muted">{t.alertSettingsOnCount.replace("{n}", String(ALERT_KINDS.length - alertSet.disabled_kinds.length)).replace("{m}", String(ALERT_KINDS.length))}</span>
          </div>
          <p className="muted" style={{ margin: 0 }}>{t.alertSettingsSub}</p>
          {access.canManage ? (
            <form className="sg-form" action={saveAlertSettings}>
              <input type="hidden" name="ws" value={ws} />
              <input type="hidden" name="client" value={client} />
              <fieldset className="as-kinds">
                <legend>{t.alertSettingsKinds}</legend>
                {ALERT_KINDS.map((k) => (
                  <label key={k} className="sg-toggle">
                    <input type="checkbox" name={`on_${k}`} defaultChecked={!alertSet.disabled_kinds.includes(k)} /> {alertTitle(k, t)}
                  </label>
                ))}
              </fieldset>
              <div className="sg-grid">
                <div>
                  <label htmlFor="as-spike">{t.alertSettingsSpike}</label>
                  <input id="as-spike" name="spike_multiple" inputMode="decimal" dir="ltr" defaultValue={spikeMultipleText(alertSet.spike_factor_pct)} />
                </div>
                <div>
                  <label htmlFor="as-spike-min">{t.alertSettingsSpikeMin} <span className="muted">({guardCurrency})</span></label>
                  <input id="as-spike-min" name="spike_min_major" type="number" min={1} max={10000000} dir="ltr" defaultValue={alertSet.spike_min_major} />
                </div>
                <div>
                  <label htmlFor="as-be-days">{t.alertSettingsBeDays}</label>
                  <input id="as-be-days" name="break_even_days" type="number" min={2} max={7} dir="ltr" defaultValue={alertSet.break_even_days} />
                </div>
                <div>
                  <label htmlFor="as-be-min">{t.alertSettingsBeMin} <span className="muted">({guardCurrency})</span></label>
                  <input id="as-be-min" name="break_even_min_spend_major" type="number" min={1} max={10000000} dir="ltr" defaultValue={alertSet.break_even_min_spend_major} />
                </div>
                <div>
                  <label htmlFor="as-orders">{t.alertSettingsOrdersMin}</label>
                  <input id="as-orders" name="orders_min_prior" type="number" min={7} max={1000000} dir="ltr" defaultValue={alertSet.orders_min_prior} />
                </div>
              </div>
              <p className="muted fine-print" style={{ margin: 0 }}>{t.alertSettingsNote}</p>
              <div><button type="submit">{t.save}</button></div>
            </form>
          ) : (
            <dl className="kv">
              {ALERT_KINDS.map((k) => (
                <Fragment key={k}><dt>{alertTitle(k, t)}</dt><dd>{alertSet.disabled_kinds.includes(k) ? t.sgOff : t.sgOn}</dd></Fragment>
              ))}
              <dt>{t.alertSettingsSpike}</dt><dd><span className="num">{spikeMultipleText(alertSet.spike_factor_pct)}×</span></dd>
              <dt>{t.alertSettingsSpikeMin}</dt><dd><span className="num">{alertSet.spike_min_major}</span> {guardCurrency}</dd>
              <dt>{t.alertSettingsBeDays}</dt><dd><span className="num">{alertSet.break_even_days}</span></dd>
              <dt>{t.alertSettingsBeMin}</dt><dd><span className="num">{alertSet.break_even_min_spend_major}</span> {guardCurrency}</dd>
              <dt>{t.alertSettingsOrdersMin}</dt><dd><span className="num">{alertSet.orders_min_prior}</span></dd>
            </dl>
          )}
        </section>
      )}

      <section id="email" className="card stack" aria-labelledby="email-h">
        <div className="card-head">
          <h2 id="email-h">{t.emailTitle}</h2>
          <span className="muted">
            {schedule && (schedule.recipients as string[]).length > 0
              ? t.emailScheduleLine.replace("{f}", freqLabel[schedule.frequency] ?? schedule.frequency).replace("{n}", String((schedule.recipients as string[]).length))
              : t.emailNoSchedule}
          </span>
        </div>
        {access.canManage && (
          <>
            {!env.emailConfigured() && <p className="notice warn">{t.emailNotConfigured}</p>}
            <form className="email-form" action={saveReportSchedule}>
              <input type="hidden" name="ws" value={ws} />
              <input type="hidden" name="client" value={client} />
              <div className="email-recipients">
                <label htmlFor="recipients">{t.emailRecipients}</label>
                <textarea id="recipients" name="recipients" rows={4} dir="ltr" aria-describedby="recipients-hint"
                  defaultValue={((schedule?.recipients as string[] | undefined) ?? []).join("\n")} />
                <div id="recipients-hint" className="muted">{t.emailRecipientsHint}</div>
              </div>
              <div className="email-options">
                <div>
                  <label htmlFor="frequency">{t.emailFrequency}</label>
                  <select id="frequency" name="frequency" defaultValue={schedule?.frequency ?? "off"}>
                    <option value="off">{t.freqOff}</option>
                    <option value="weekly">{t.freqWeekly}</option>
                    <option value="monthly">{t.freqMonthly}</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="weekday">{t.emailWeekday}</label>
                  <select id="weekday" name="weekday" defaultValue={String(schedule?.send_weekday ?? 7)}>
                    {weekdays.map((d) => <option key={d} value={d}>{t[`weekday${d}`]}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="language">{t.emailLanguage}</label>
                  <select id="language" name="language" defaultValue={schedule?.language ?? "ar"}>
                    <option value="ar">{t.langAr}</option>
                    <option value="en">{t.langEn}</option>
                  </select>
                </div>
                <button type="submit">{t.save}</button>
              </div>
            </form>
            <p className="fine-print">{t.emailSendNowHint}</p>
          </>
        )}
        {unsubscribedRows && unsubscribedRows.length > 0 && (
          <div className="notice" role="note">
            <p style={{ margin: 0 }}>{t.emailUnsubscribedList}</p>
            <ul className="unsub-list">
              {unsubscribedRows.map((u) => (
                <li key={u.email}>
                  <bdi dir="ltr">{u.email}</bdi> <span className="num muted">{new Date(u.unsubscribed_at).toISOString().slice(0, 10)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {recentDeliveries && recentDeliveries.length > 0 && (
          <div className="table-wrap">
            <table className="data-table compact">
              <caption className="sr-only">{t.emailHistory}</caption>
              <tbody>
                {recentDeliveries.map((d) => (
                  <tr key={d.id}>
                    <td dir="ltr">{d.recipient}</td>
                    <td><span className="num">{df.period(d.period_from, d.period_to)}</span></td>
                    <td>
                      <span className={`badge ${d.status === "sent" ? "ok" : "drift"}`}>
                        {d.status === "sent" ? t.deliverySent : `${t.deliveryFailed}${d.error_code ? ` (${d.error_code})` : ""}`}
                      </span>
                    </td>
                    <td className="n"><span className="num muted">{df.dt(d.created_at)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {access.canGenerate && onboarding?.completed_at && (
        <p className="fine-print no-print"><a href={`${base}/onboarding`}>{t.onbOpen}</a></p>
      )}

      {access.role === "owner" && (
        <section id="delete" className="card stack danger-card no-print" aria-labelledby="delete-h">
          <h2 id="delete-h">{t.deleteClientTitle}</h2>
          <p>{t.deleteClientText}</p>
          <p className="muted">{t.deleteClientKept}</p>
          <form action={deleteClient} className="delete-form">
            <input type="hidden" name="ws" value={ws} />
            <input type="hidden" name="client" value={client} />
            <label htmlFor="delete-confirm">{t.deleteClientConfirm} <strong><bdi>{access.client?.name}</bdi></strong></label>
            <input id="delete-confirm" name="confirm" required autoComplete="off" />
            <button type="submit" className="danger">{t.deleteClientButton}</button>
          </form>
        </section>
      )}
    </div>
  );
}

/** "Last synced …", or the last failure with its hint, under each connected account. */
function AccountSyncLine({ sync, t, lang, df }: {
  sync: ReturnType<typeof accountSyncs> extends Map<string, infer V> ? V | undefined : never;
  t: Record<string, string>;
  lang: "ar" | "en";
  df: DateFormat;
}) {
  if (!sync?.last) return <span className="muted small">{t.notSyncedYet}</span>;
  const failed = sync.last.status === "failed";
  return (
    <span className={`small ${failed ? "sync-failed" : "muted"}`}>
      {failed ? (
        <>
          {t.lastSyncFailed} <span className="num">{df.dt(sync.last.started_at)}</span>
          {sync.last.error_code && <> · {hintFor(sync.last.error_code, lang) ?? <code className="num">{sync.last.error_code}</code>}</>}
        </>
      ) : sync.last.status === "running" ? (
        <>{t.syncRunning}</>
      ) : (
        <>{t.lastSynced} <span className="num">{df.dt(sync.lastSucceededAt ?? sync.last.started_at)}</span></>
      )}
    </span>
  );
}

/** How long a connection's token lasts (ADR-047): warn 14 days ahead, "expired" after. */
function TokenExpiryLine({ expiresAt, t, df }: { expiresAt: string | null; t: Record<string, string>; df: DateFormat }) {
  if (!expiresAt) return <span className="small muted">{t.tokenNoExpiry}</span>;
  const ms = new Date(expiresAt).getTime() - Date.now();
  const date = <span className="num">{df.dt(expiresAt)}</span>;
  const [before, after = ""] = (ms <= 0 ? t.tokenExpired : ms < 14 * 86_400_000 ? t.tokenReconnectBy : t.tokenValidUntil).split("{date}");
  return <span className={ms < 14 * 86_400_000 ? "small badge drift" : "small muted"}>{before}{date}{after}</span>;
}
