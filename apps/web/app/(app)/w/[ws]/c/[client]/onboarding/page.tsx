import { notFound } from "next/navigation";
import { ITEM_STATUSES, TEMPLATES, WAITING_ON } from "@glio/sync";
import { PageHeader } from "@/components/app/PageHeader";
import { clientAccess } from "@/lib/authz";
import { getDict } from "@/lib/i18n";
import { type OnboardingItem, fillMessage, summarize } from "@/lib/onboarding";
import { riyadhDateTime } from "@/lib/sync-status";
import { runChecksAction, saveOnboardingItem, setOnboardingComplete, startOnboardingAction } from "./actions";

const STATUS_BADGE: Record<string, string> = { not_started: "other", configured: "info", verified: "ok", blocked: "bad", out_of_scope: "other" };

/** The client's onboarding checklist (ADR-049). GLIO team only: client viewers get a 404. */
export default async function OnboardingPage({
  params, searchParams,
}: { params: Promise<{ ws: string; client: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws, client } = await params;
  const q = await searchParams;
  const { lang, t } = await getDict();
  const access = await clientAccess(ws, client);
  if (!access.client || !access.canGenerate) notFound(); // staff only; client viewers never see it
  const tt = t as Record<string, string>;
  const [{ data: ob }, { data: rows }] = await Promise.all([
    access.supabase.from("client_onboarding").select("template, store_url, started_at, completed_at, last_scan_at, last_scan").eq("client_id", client).maybeSingle(),
    access.supabase.from("onboarding_items")
      .select("item_key, position, status, waiting_on, blocks_launch, reference, note, evidence, status_source, updated_at")
      .eq("client_id", client).order("position"),
  ]);
  const items = (rows ?? []) as OnboardingItem[];
  const sum = summarize(items);
  const base = `/w/${ws}/c/${client}`;
  const hidden = (<><input type="hidden" name="ws" value={ws} /><input type="hidden" name="client" value={client} /></>);
  const domain = ob?.store_url ? new URL(ob.store_url).hostname : null;
  const gtm = items.find((i) => i.item_key === "gtm")?.reference ?? null;
  const values = { client: access.client.name, domain, gtm, developer: null };
  const messages = ob ? [
    ["onbMsgDocsTitle", "onbMsgDocs"],
    ...(ob.template === "custom" ? [["onbMsgDevTitle", "onbMsgDev"]] : []),
    ...(ob.template === "app" ? [["onbMsgAppTitle", "onbMsgApp"]] : []),
    ["onbMsgQrTitle", "onbMsgQr"],
  ] : [];
  const scanError = (ob?.last_scan as { error?: string } | null)?.error ?? null;

  return (
    <div className="page">
      <PageHeader crumbs={[{ href: base, label: access.client.name }]} title={t.onbTitle} subtitle={t.onbSub} />
      {q.e && (
        <p className="notice error" role="alert">
          {q.e === "url" ? t.onbBadUrl : q.e === "forbidden" ? t.notAllowed : t.onbError} {q.code && <code className="num">({q.code})</code>}
        </p>
      )}
      {q.ok === "saved" && <p className="notice" role="status">{t.onbSaved}</p>}
      {q.ok === "checked" && (
        <p className={q.scan ? "notice warn" : "notice"} role="status">
          {t.onbChecksDone.replace("{n}", q.n ?? "0")} {q.scan && <>{t.onbScanFailed} <code className="num">{q.scan}</code></>}
        </p>
      )}

      {(!ob || q.change === "1") && (
        access.canManage ? (
          <form className="card stack" action={startOnboardingAction}>
            {hidden}
            <h2>{ob ? t.onbRestart : t.onbStart}</h2>
            <fieldset className="choice">
              <legend>{t.onbTemplate}</legend>
              {TEMPLATES.map((tpl) => (
                <label key={tpl}><input type="radio" name="template" value={tpl} defaultChecked={(ob?.template ?? "zid") === tpl} /> {tt[`onbTemplate_${tpl}`]}</label>
              ))}
            </fieldset>
            <label>
              {t.onbStoreUrl}
              <input name="store_url" type="text" inputMode="url" dir="ltr" maxLength={500} defaultValue={ob?.store_url ?? ""} placeholder="https://" />
            </label>
            <p className="fine-print">{t.onbStoreUrlHint}</p>
            <div className="row-actions"><button type="submit">{ob ? t.onbRestart : t.onbStart}</button></div>
          </form>
        ) : <p className="muted">{t.onbNone}</p>
      )}

      {ob && (
        <>
          <section className="card stack" aria-label={t.onbCardTitle}>
            <div className="card-head">
              <h2>{tt[`onbTemplate_${ob.template}`]}{domain && <> · <bdi dir="ltr">{domain}</bdi></>}</h2>
              <span className={`badge ${sum.open === 0 ? "ok" : "drift"}`}>{t.onbProgress.replace("{v}", String(sum.verified)).replace("{t}", String(sum.total))}</span>
            </div>
            <p>
              {sum.blockingLaunch > 0 && <><strong>{t.onbBlocking.replace("{n}", String(sum.blockingLaunch))}</strong> · </>}
              {fillMessage(t.onbWaitingSummary, Object.fromEntries(Object.entries(sum.waiting).map(([k, v]) => [k, String(v)])))}
            </p>
            {ob.completed_at && <p className="notice" role="status">{t.onbCompleted.replace("{date}", riyadhDateTime(ob.completed_at))}</p>}
            {ob.last_scan_at && (
              <p className="fine-print">
                {t.onbLastScan}: <span className="num">{riyadhDateTime(ob.last_scan_at)}</span>
                {scanError && <> · {t.onbScanFailed} <code className="num">{scanError}</code></>}
              </p>
            )}
            <div className="row-actions">
              {access.canManage && <form action={runChecksAction}>{hidden}<button type="submit">{t.onbRunChecks}</button></form>}
              <a className="button secondary" href={`${base}/onboarding/export?format=xlsx`}>{t.onbExportXlsx}</a>
              <a className="link-button" href={`${base}/onboarding/export`}>{t.onbExport}</a>
              {access.canManage && (
                <form action={setOnboardingComplete}>
                  {hidden}<input type="hidden" name="done" value={ob.completed_at ? "0" : "1"} />
                  <button type="submit" className="secondary">{ob.completed_at ? t.onbReopen : t.onbComplete}</button>
                </form>
              )}
              {access.canManage && q.change !== "1" && <a className="link-button" href={`${base}/onboarding?change=1`}>{t.onbRestart}</a>}
            </div>
          </section>

          <ul className="onb-list">
            {items.map((i) => (
              <li key={i.item_key} id={i.item_key} className="onb-item">
                <div className="onb-item-head">
                  <span className="onb-item-title">{tt[`onb_${i.item_key}`] ?? i.item_key}</span>
                  <span>
                    <span className={`badge ${STATUS_BADGE[i.status]}`}>{tt[`onbStatus_${i.status}`]}</span>{" "}
                    {i.status !== "verified" && i.status !== "out_of_scope" && <span className="badge other">{tt[`onbWaiting_${i.waiting_on}`]}</span>}
                    {i.blocks_launch && i.status !== "verified" && i.status !== "out_of_scope" && <> <span className="badge drift">{t.onbBlocksLaunch}</span></>}
                  </span>
                </div>
                {i.evidence && <p className="onb-evidence">{t.onbAuto} <bdi>{i.evidence}</bdi></p>}
                {access.canManage ? (
                  <form className="onb-fields" action={saveOnboardingItem}>
                    {hidden}<input type="hidden" name="item" value={i.item_key} />
                    <label>{t.onbStatus}
                      <select name="status" defaultValue={i.status}>
                        {ITEM_STATUSES.map((s) => <option key={s} value={s}>{tt[`onbStatus_${s}`]}</option>)}
                      </select>
                    </label>
                    <label>{t.onbWaitingOn}
                      <select name="waiting_on" defaultValue={i.waiting_on}>
                        {WAITING_ON.map((w) => <option key={w} value={w}>{tt[`onbWaiting_${w}`]}</option>)}
                      </select>
                    </label>
                    <label>{t.onbReference}<input type="text" name="reference" dir="ltr" maxLength={200} defaultValue={i.reference ?? ""} /></label>
                    <label className="onb-note">{t.onbNote}<input type="text" name="note" maxLength={1000} defaultValue={i.note ?? ""} /></label>
                    <label className="choice-inline"><input type="checkbox" name="blocks_launch" defaultChecked={i.blocks_launch} /> {t.onbBlocksLaunch}</label>
                    <button type="submit" className="secondary">{t.onbSave}</button>
                  </form>
                ) : (
                  (i.reference || i.note) && <p className="small">{i.reference && <code dir="ltr">{i.reference}</code>} {i.note}</p>
                )}
              </li>
            ))}
          </ul>

          <section className="card stack" aria-labelledby="onb-msgs">
            <h2 id="onb-msgs">{t.onbMessages}</h2>
            {messages.map(([title, body]) => (
              <details key={body} className="onb-msg">
                <summary>{tt[title!]}</summary>
                <textarea readOnly dir={body === "onbMsgQr" || lang === "ar" ? "rtl" : "ltr"} defaultValue={fillMessage(tt[body!]!, values)} />
              </details>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
