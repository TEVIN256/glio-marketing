"use server";

import { redirect } from "next/navigation";
import { safeNext } from "@/lib/safe-next";
import { requireUser } from "@/lib/supabase/server";
import { cleanCode, verifiedAuthenticators } from "@/lib/two-step";

/**
 * The code after the password (ADR-058). The person may have two authenticator apps; a code is tried against each
 * (each app has its own secret). Success upgrades this session to 'aal2'.
 */
export async function verifyTwoStep(formData: FormData) {
  const next = safeNext(formData.get("next"));
  const back = (e: string) => redirect(`/login/two-step?e=${e}${next === "/app" ? "" : `&next=${encodeURIComponent(next)}`}`);
  const code = cleanCode(formData.get("code"));
  if (!code) back("format");
  const { supabase, user, secondStepPending } = await requireUser({ allowSecondStepPending: true });
  if (!secondStepPending) redirect(next);

  let failure = "code";
  for (const factor of verifiedAuthenticators(user.factors)) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code! });
    if (!error) {
      console.info(JSON.stringify({ event: "two_step_verified" }));
      redirect(next);
    }
    console.error(JSON.stringify({ event: "two_step_verify_failed", code: error.code ?? null, status: error.status ?? null }));
    if (error.status === 429 || error.code === "over_request_rate_limit") {
      failure = "rate";
      break;
    }
  }
  back(failure);
}
