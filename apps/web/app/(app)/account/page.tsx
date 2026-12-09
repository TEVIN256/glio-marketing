import { accountDeletionBlockers } from "@glio/sync";
import { PageHeader } from "@/components/app/PageHeader";
import { env } from "@/lib/env";
import { getDict } from "@/lib/i18n";
import { serverDb } from "@/lib/server-db";
import { TwoStepSetup } from "@/components/app/TwoStepSetup";
import { requireUser } from "@/lib/supabase/server";
import { MAX_AUTHENTICATORS, verifiedAuthenticators } from "@/lib/two-step";
import { deleteMyAccount, saveEmailSettings, sendWhatsAppTest } from "./actions";
import { removeTwoStepDevice } from "./two-step-actions";
import { switchCalendar } from "@/app/actions";
import { CALENDARS, dateFormat } from "@/lib/dates";

/** The signed-in person's own account: who they are, two-step sign-in (ADR-058), how dates are shown (ADR-060), and deleting the account. */
export default async function AccountPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const { lang, t, df } = await getDict();
  const { supabase, user, requiredBy } = await requireUser({ allowTwoStepSetup: true });
  // Server read of this person's own owner rows only (their id comes from the verified session).
  const blockers = await accountDeletionBlockers(serverDb(), user.id);
  const devices = verifiedAuthenticators(user.factors);
  const now = new Date().toISOString();
  // Emails per workspace where this person is an owner or manager (the only ones these emails go to).
  const { data: roles } = await supabase.from("memberships").select("workspace_id, role").eq("user_id", user.id).in("role", ["owner", "manager"]);
  const wsIds = (roles ?? []).map((r) => r.workspace_id as string);
  const [{ data: wsRows }, { data: settings }] = wsIds.length
    ? await Promise.all([
      supabase.from("workspaces").select("id, name").in("id", wsIds).order("name"),
      supabase.from("notification_settings").select("workspace_id, approvals_email, alerts_email, alerts_whatsapp, whatsapp_number").eq("user_id", user.id),
    ])
    : [{ data: [] }, { data: [] }];
  const setting = (ws: string) => (settings ?? []).find((x) => x.workspace_id === ws);
  const whatsapp = env.whatsappConfigured();
  const savedNumber = ((settings ?? []).find((x) => x.alerts_whatsapp && x.whatsapp_number)?.whatsapp_number as string | undefined) ?? "";
  const calName = { gregorian: t.calendarGregorian, both: t.calendarBoth, hijri: t.calendarHijri };
  const done = { on: t.twoStepEnabled, added: t.twoStepAdded, removed: t.twoStepRemoved, off: t.twoStepTurnedOff }[q.ts ?? ""];
  const removeError = { format: t.twoStepFormat, code: t.twoStepBadCode, rate: t.twoStepRate, failed: t.twoStepFailed, required: t.twoStepKeepOne }[q.tse ?? ""];

  return (
    <div className="page">
      <PageHeader title={t.accountTitle} subtitle={<bdi dir="ltr">{user.email}</bdi>} />
      {q.e === "confirm" && <p className="notice error" role="alert">{t.accountConfirmError}</p>}
      {q.e === "sole_owner" && <p className="notice error" role="alert">{t.accountSoleOwner}</p>}
      {q.e === "not_configured" && <p className="notice error" role="alert">{t.accountNotConfigured}</p>}
      {q.e === "delete" && <p className="notice error" role="alert">{t.accountDeleteError} {q.code && <code className="num">({q.code})</code>}</p>}

      <section id="two-step" className="card stack" aria-labelledby="two-step-h">
        <div className="card-head">
          <h2 id="two-step-h">{t.twoStepTitle}</h2>
          <span className={`badge ${devices.length ? "ok" : "other"}`}>{devices.length ? t.twoStepOn : t.twoStepOffShort}</span>
        </div>
        {done && <p className="notice" role="status">{done}</p>}
        {requiredBy.length > 0 && devices.length === 0 && (
          <p className="notice warn" role="alert">{t.twoStepRequiredBy.replace("{workspaces}", requiredBy.join(lang === "ar" ? "، " : ", "))}</p>
        )}
        {removeError && <p className="notice error" role="alert">{removeError}</p>}
        <p>{t.twoStepIntro}</p>
        {devices.length === 0 && <p className="muted">{t.twoStepOff}</p>}
        {devices.length > 0 && (
          <ul className="two-step-devices">
            {devices.map((f) => (
              <li key={f.id}>
                <div>
                  <strong><bdi>{f.friendly_name || t.twoStepDefaultDevice}</bdi></strong>
                  <div className="muted">{t.twoStepAddedOn} <span className="num">{df.dt(f.created_at)}</span></div>
                </div>
                <details>
                  <summary className="link-button">{t.twoStepRemove}</summary>
                  <form action={removeTwoStepDevice} className="stack">
                    <input type="hidden" name="factorId" value={f.id} />
                    <label htmlFor={`rm-${f.id}`}>{t.twoStepRemoveHint}{devices.length === 1 && <> {t.twoStepRemoveLast}</>}</label>
                    <input id={`rm-${f.id}`} name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required maxLength={9}
                      dir="ltr" className="num code-input" />
                    <div><button type="submit" className="danger">{t.twoStepRemove}</button></div>
                  </form>
                </details>
              </li>
            ))}
          </ul>
        )}
        {devices.length < MAX_AUTHENTICATORS && (
          <>
            {devices.length === 1 && <p className="muted">{t.twoStepBackupHint}</p>}
            <TwoStepSetup labels={{
              start: devices.length ? t.twoStepAddBackup : t.twoStepSetUp, deviceName: t.twoStepDeviceName, defaultDevice: t.twoStepDefaultDevice,
              continue: t.twoStepContinue, scan: t.twoStepScan, key: t.twoStepKey, enterCode: t.twoStepEnterCode, code: t.twoStepCode,
              confirm: devices.length ? t.twoStepConfirmBackup : t.twoStepConfirm, cancel: t.twoStepCancel, format: t.twoStepFormat,
              badCode: t.twoStepBadCode, rate: t.twoStepRate, failed: t.twoStepFailed, max: t.twoStepMax, disabled: t.twoStepDisabled,
              qrAlt: t.twoStepQrAlt,
            }} />
          </>
        )}
      </section>

      <section id="emails" className="card stack" aria-labelledby="emails-h">
        <h2 id="emails-h">{t.emailsTitle}</h2>
        {q.em === "saved" && <p className="notice" role="status">{t.emailsSaved}</p>}
        {q.e === "emails" && <p className="notice error" role="alert">{t.emailsError} {q.code && <code className="num">({q.code})</code>}</p>}
        {q.wa === "sent" && <p className="notice" role="status">{t.whatsappTestSent.replace("{number}", savedNumber)}</p>}
        {q.e === "whatsapp_number" && <p className="notice error" role="alert">{t.whatsappBadNumber}</p>}
        {q.e === "wa_wait" && <p className="notice error" role="alert">{t.whatsappTestWait}</p>}
        {q.e === "wa_no_number" && <p className="notice error" role="alert">{t.whatsappTestNoNumber}</p>}
        {q.e === "wa_test" && <p className="notice error" role="alert">{t.whatsappTestError} {q.code && <code className="num">({q.code})</code>}</p>}
        {(wsRows ?? []).length === 0 ? <p className="muted">{t.emailsNone}</p> : (
          <form className="stack" action={saveEmailSettings}>
            <p className="muted">{t.emailsIntro}</p>
            <table className="data-table">
              <thead><tr><th>{t.workspaces}</th><th>{t.emailsApprovals}</th><th>{t.emailsAlerts}</th>{whatsapp && <th>{t.whatsappColumn}</th>}</tr></thead>
              <tbody>
                {(wsRows ?? []).map((w) => (
                  <tr key={w.id}>
                    <td><bdi>{w.name}</bdi><input type="hidden" name="ws" value={w.id} /></td>
                    <td><input type="checkbox" name={`approvals_${w.id}`} aria-label={`${t.emailsApprovals}: ${w.name}`} defaultChecked={setting(w.id)?.approvals_email ?? true} /></td>
                    <td><input type="checkbox" name={`alerts_${w.id}`} aria-label={`${t.emailsAlerts}: ${w.name}`} defaultChecked={setting(w.id)?.alerts_email ?? true} /></td>
                    {whatsapp && <td><input type="checkbox" name={`whatsapp_${w.id}`} aria-label={`${t.whatsappColumn}: ${w.name}`} defaultChecked={setting(w.id)?.alerts_whatsapp ?? false} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
            {whatsapp ? (
              <div className="stack">
                <label htmlFor="whatsapp_number">{t.whatsappNumber}</label>
                <input id="whatsapp_number" name="whatsapp_number" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" maxLength={20}
                  defaultValue={savedNumber} placeholder="+9665XXXXXXXX" className="num" />
                <p className="fine-print">{t.whatsappNumberHint}</p>
              </div>
            ) : <p className="fine-print">{t.whatsappNotSetUp}</p>}
            <div><button type="submit">{t.emailsSave}</button></div>
          </form>
        )}
        {whatsapp && savedNumber && (
          <form action={sendWhatsAppTest}><button type="submit" className="secondary">{t.whatsappTest}</button></form>
        )}
      </section>

      <section id="dates" className="card stack" aria-labelledby="dates-h">
        <h2 id="dates-h">{t.datesTitle}</h2>
        <p className="muted">{t.datesIntro}</p>
        {q.cal === "saved" && <p className="notice" role="status">{t.datesSaved}</p>}
        <form className="stack" action={switchCalendar}>
          <fieldset className="choice">
            <legend className="sr-only">{t.datesTitle}</legend>
            {CALENDARS.map((c) => (
              <label key={c}>
                <input type="radio" name="calendar" value={c} defaultChecked={df.cal === c} /> {calName[c]}
                <span className="muted fine-print"> · <span className="num">{dateFormat(lang, c).dt(now)}</span></span>
              </label>
            ))}
          </fieldset>
          <p className="fine-print">{t.datesNote}</p>
          <div><button type="submit">{t.datesSave}</button></div>
        </form>
      </section>

      <section id="delete-account" className="card stack danger-card" aria-labelledby="delete-account-h">
        <h2 id="delete-account-h">{t.accountDeleteTitle}</h2>
        <p>{t.accountDeleteText}</p>
        <p className="muted">{t.accountDeleteKept}</p>
        {blockers.length > 0 ? (
          <div className="notice warn">
            <p style={{ margin: 0 }}>{t.accountBlocked}</p>
            <ul>
              {blockers.map((b) => (
                <li key={b.id}><a href={`/w/${b.id}/team#delete-ws`}><bdi>{b.name}</bdi></a>{b.members > 1 ? ` · ${t.accountBlockedMembers.replace("{n}", String(b.members - 1))}` : ""}</li>
              ))}
            </ul>
          </div>
        ) : !env.accountDeletionConfigured() ? (
          <p className="notice">{t.accountNotConfigured}</p>
        ) : (
          <form action={deleteMyAccount} className="delete-form">
            <label htmlFor="confirm-email">{t.accountConfirm} <strong><bdi dir="ltr">{user.email}</bdi></strong></label>
            <input id="confirm-email" name="confirm" type="email" required autoComplete="off" dir="ltr" />
            <button type="submit" className="danger">{t.accountDeleteButton}</button>
          </form>
        )}
      </section>
    </div>
  );
}
