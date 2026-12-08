import { redirect } from "next/navigation";
import { signOut } from "@/app/actions";
import { getDict } from "@/lib/i18n";
import { safeNext } from "@/lib/safe-next";
import { COMPANY } from "@/lib/site";
import { requireUser } from "@/lib/supabase/server";
import { verifyTwoStep } from "./actions";

/** After the password, for people who turned on two-step sign-in (ADR-058). */
export default async function TwoStepPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { t } = await getDict();
  const q = await searchParams;
  const next = safeNext(q.next);
  const { user, secondStepPending } = await requireUser({ allowSecondStepPending: true });
  if (!secondStepPending) redirect(next);
  const error = { code: t.twoStepBadCode, format: t.twoStepFormat, rate: t.twoStepRate }[q.e ?? ""];

  return (
    <div className="auth stack">
      <h1>{t.twoStepPageTitle}</h1>
      <p className="muted">{t.twoStepPageSub} <bdi dir="ltr">{user.email}</bdi></p>
      {error && <p className="notice error" role="alert">{error}</p>}
      <form className="card stack" action={verifyTwoStep}>
        <input type="hidden" name="next" value={next} />
        <div>
          <label htmlFor="two-step-code">{t.twoStepCode}</label>
          <input id="two-step-code" name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required autoFocus
            maxLength={9} dir="ltr" className="num code-input" aria-describedby={error ? undefined : "two-step-hint"} />
          <div id="two-step-hint" className="muted">{t.twoStepFormat}</div>
        </div>
        <button type="submit">{t.twoStepVerify}</button>
      </form>
      <p className="fine-print">{t.twoStepLost.replace("{email}", COMPANY.email)}</p>
      <form action={signOut}><button type="submit" className="link-button">{t.signOut}</button></form>
    </div>
  );
}
