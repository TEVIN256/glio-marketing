"use client";

import { useActionState } from "react";
import { type ConfirmState, type SetupState, confirmTwoStepSetup, startTwoStepSetup } from "@/app/(app)/account/two-step-actions";
import { groupSecret } from "@/lib/two-step";

export interface TwoStepLabels {
  start: string; deviceName: string; defaultDevice: string; continue: string; scan: string; key: string; enterCode: string;
  code: string; confirm: string; cancel: string; format: string; badCode: string; rate: string; failed: string; max: string; disabled: string;
  qrAlt: string;
}

/**
 * Adding an authenticator app (ADR-058): name the device, scan the QR code (or type the key), confirm with a code.
 * The QR code and key live only in this component's memory: never in a URL, cookie or log.
 */
export function TwoStepSetup({ labels: l }: { labels: TwoStepLabels }) {
  const [setup, start, starting] = useActionState<SetupState, FormData>(startTwoStepSetup, { step: "start" });
  const [check, confirm, confirming] = useActionState<ConfirmState, FormData>(confirmTwoStepSetup, {});

  if (setup.step === "start") {
    const error = setup.error && { max: l.max, disabled: l.disabled, failed: l.failed }[setup.error];
    return (
      <form action={start} className="stack two-step-start">
        {error && <p className="notice error" role="alert">{error}</p>}
        <div>
          <label htmlFor="two-step-name">{l.deviceName}</label>
          <input id="two-step-name" name="name" type="text" maxLength={40} placeholder={l.defaultDevice} autoComplete="off" />
        </div>
        <div><button type="submit" disabled={starting} aria-busy={starting}>{l.start}</button></div>
      </form>
    );
  }

  const error = check.error && { format: l.format, code: l.badCode, rate: l.rate, failed: l.failed }[check.error];
  return (
    <div className="two-step-scan stack">
      <p>{l.scan}</p>
      <div className="two-step-qr">
        {/* An SVG data URL made by Supabase Auth from the otpauth:// link. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={setup.qr} alt={l.qrAlt} width={180} height={180} />
        <div>
          <div className="muted">{l.key}</div>
          <code className="two-step-key" dir="ltr">{groupSecret(setup.secret)}</code>
        </div>
      </div>
      <form action={confirm} className="stack">
        <input type="hidden" name="factorId" value={setup.factorId} />
        {error && <p className="notice error" role="alert">{error}</p>}
        <div>
          <label htmlFor="two-step-new-code">{l.enterCode}</label>
          <input id="two-step-new-code" name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required
            maxLength={9} dir="ltr" className="num code-input" />
        </div>
        <div className="row-actions">
          <button type="submit" disabled={confirming} aria-busy={confirming}>{l.confirm}</button>
          <a className="link-button" href="/account#two-step">{l.cancel}</a>
        </div>
      </form>
    </div>
  );
}
