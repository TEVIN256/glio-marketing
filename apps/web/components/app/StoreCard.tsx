import { roundRatio } from "@glio/reports";
import type { Period } from "@/lib/delta";
import { hintFor } from "@/lib/errors";
import type { Dict } from "@/lib/i18n";
import { formatMoney } from "@/lib/money-display";
import type { StoreView } from "@/lib/store";
import { riyadhDateTime } from "@/lib/sync-status";
import { PendingButton } from "./PendingButton";

type Action = (formData: FormData) => Promise<void>;

/**
 * Store sales (Zid, ADR-039, or Salla, ADR-073; read-only): what the store actually sold in the period, overall
 * ROAS (store net sales ÷ ad spend, independent of any platform's attribution) and the
 * tracking check (TikTok-reported website purchase value vs real store sales).
 */
export function StoreCard({
  view, t, lang, ws, client, period, canManage, actions, dt = riyadhDateTime,
}: {
  view: StoreView | null;
  t: Dict;
  lang: "ar" | "en";
  ws: string;
  client: string;
  period: Period;
  canManage: boolean;
  /** connect = Zid, connectSalla = Salla; a platform's button shows only when its action is given (app keys set). */
  actions: { connect?: Action; connectSalla?: Action; sync: Action; disconnect: Action };
  /** Date-time formatter honouring the person's calendar setting (defaults to Gregorian). */
  dt?: (iso: string) => string;
}) {
  const hidden = (
    <>
      <input type="hidden" name="ws" value={ws} />
      <input type="hidden" name="client" value={client} />
    </>
  );
  const money = (minor: bigint) => (view?.currency ? <span className="num">{formatMoney(String(minor), view.currency, lang)}</span> : <span className="muted">—</span>);

  if (!view) {
    return (
      <section id="store" className="card stack" aria-labelledby="store-h">
        <div className="card-head"><h2 id="store-h">{t.storeTitle}</h2></div>
        <p className="muted">{t.storeIntro}</p>
        {canManage && (actions.connect || actions.connectSalla) && (
          <div className="row-actions">
            {actions.connect && (
              <form action={actions.connect}>
                {hidden}
                <button type="submit">{t.zidConnect}</button>
              </form>
            )}
            {actions.connectSalla && (
              <form action={actions.connectSalla}>
                {hidden}
                <button type="submit" className={actions.connect ? "secondary" : undefined}>{t.sallaConnect}</button>
              </form>
            )}
          </div>
        )}
        {actions.connect && <p className="fine-print">{t.zidConnectHint}</p>}
        {actions.connectSalla && <p className="fine-print">{t.sallaConnectHint}</p>}
      </section>
    );
  }

  const c = view.connection;
  const platformName = c.platform === "salla" ? "Salla" : "Zid";
  const reconnect = c.platform === "salla" ? actions.connectSalla : actions.connect;
  const roas = view.adSpendMinor && view.adSpendMinor > 0n && view.currency ? roundRatio(view.netMinor, view.adSpendMinor, 2) : null;
  const verdict = {
    double_counting: { text: t.trackDouble, tone: "bad" },
    pixel_missing: { text: t.trackPixel, tone: "bad" },
    consistent: { text: t.trackOk, tone: "good" },
    not_enough_data: { text: t.trackNotEnough, tone: "neutral" },
  }[view.tracking];
  const share = view.tiktokWebValueMinor !== null && view.grossMinor > 0n ? roundRatio(view.tiktokWebValueMinor * 100n, view.grossMinor, 0) : null;

  return (
    <section id="store" className="card stack" aria-labelledby="store-h">
      <div className="card-head">
        <h2 id="store-h">{t.storeTitle}</h2>
        <span className={`badge ${c.status === "active" ? "ok" : "drift"}`}>{c.status === "active" ? t.statusActive : t.storeNeedsReconnect}</span>
      </div>
      <p className="small">
        <strong><bdi>{c.name ?? c.externalStoreId}</bdi></strong>
        <span className="muted"> · <bdi dir="ltr">{platformName} {c.externalStoreId}</bdi>
          {c.lastSyncedAt && <> · {t.storeLastSynced} <span className="num">{dt(c.lastSyncedAt)}</span></>}</span>
      </p>
      {c.lastErrorCode && (
        <p className="notice error" role="alert">{t.storeError} {hintFor(c.lastErrorCode, lang)} <code className="num">({c.lastErrorCode})</code></p>
      )}

      {view.today && (
        <>
          <p className="small"><strong>{t.storeTodayTitle}</strong>{" "}
            <span className="muted">{t.storeTodayChecked} <span className="num">{dt(view.today.checkedAt)}</span>
              {view.today.zidEvent && <> · {t.storeTodayFromZid.replace("{e}", zidEventLabel(view.today.zidEvent, t))}</>}
              {view.today.cancelledOrders > 0 && <> · {t.storeCancelled} <span className="num">{view.today.cancelledOrders}</span></>}
              {" "}· {t.storeTodayNote}</span></p>
          <div className="profit-grid" role="status">
            <div className="today-tile"><div className="kpi-label">{t.storeOrders}</div>
              <div className="today-value"><span className="num">{view.today.orders}</span></div></div>
            <div className="today-tile"><div className="kpi-label">{t.storeNetSales}</div>
              <div className="today-value"><span className="num">{formatMoney(String(view.today.netMinor), view.today.currency, lang)}</span></div></div>
          </div>
          <p className="small"><strong>{t.storePeriodTitle}</strong></p>
        </>
      )}
      <div className="profit-grid">
        <div className="today-tile"><div className="kpi-label">{t.storeOrders}</div>
          <div className="today-value"><span className="num">{view.orders}</span></div></div>
        <div className="today-tile"><div className="kpi-label">{t.storeNetSales}</div>
          <div className="today-value">{money(view.netMinor)}</div></div>
        <div className="today-tile"><div className="kpi-label">{t.storeOverallRoas}</div>
          <div className="today-value">{roas ? <span className="num">{roas}×</span> : <span className="muted">—</span>}</div></div>
      </div>
      <p className="small muted">
        {t.storeGross} {money(view.grossMinor)} · {t.storeRefunded} {money(view.refundedMinor)} ·{" "}
        {t.storeCancelled} <span className="num">{view.cancelledOrders}</span>
        {view.partiallyRefundedOrders > 0 && <> · {t.storePartial.replace("{n}", String(view.partiallyRefundedOrders))}</>}
      </p>
      {c.lastSyncedAt && !c.lastErrorCode && view.orders === 0 && view.daysWithData === view.periodDays && (
        <p className="notice" role="status">{t.storeNoOrders}</p>
      )}
      {view.daysWithData < view.periodDays && (
        <p className="notice" role="status">
          {t.storeDaysMissing.replace("{n}", String(view.daysWithData)).replace("{m}", String(view.periodDays))}
        </p>
      )}

      <div className={`kpi-note ${verdict.tone}`} role="status">
        <strong>{t.trackTitle}:</strong> {verdict.text}
        {share !== null && <> {t.trackShare.replace("{n}", share)}</>}
      </div>
      <p className="fine-print">{t.storeFinePrint}</p>

      {canManage && (
        <div className="row-actions store-actions">
          <form action={actions.sync}>
            {hidden}
            <input type="hidden" name="from" value={period.from} />
            <input type="hidden" name="to" value={period.to} />
            <PendingButton className="secondary" label={t.storeSync} pendingLabel={t.syncRunning} />
          </form>
          {c.status !== "active" && reconnect && (
            <form action={reconnect}>
              {hidden}
              <button type="submit">{t.storeReconnect}</button>
            </form>
          )}
          <details className="row-menu disconnect-menu">
            <summary className="link-button">{t.storeDisconnect}</summary>
            <form className="row-menu-panel stack" action={actions.disconnect}>
              {hidden}
              <input type="hidden" name="connection" value={c.id} />
              <p className="small">{t.storeDisconnectExplain}</p>
              <button type="submit" className="secondary danger">{t.storeDisconnectConfirm}</button>
            </form>
          </details>
        </div>
      )}
    </section>
  );
}

/** Zid's order event, in words (ADR-081). */
function zidEventLabel(event: string, t: Dict): string {
  return ({
    "order.create": t.zidEventOrderCreate,
    "order.status.update": t.zidEventOrderStatus,
    "order.payment_status.update": t.zidEventOrderPayment,
    "order.refund.create": t.zidEventOrderRefund,
  } as Record<string, string>)[event] ?? event;
}
