import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "../env";
import { safeNext } from "../safe-next";
import { PATH_HEADER, needsSecondStep, tokenAal } from "../two-step";

/**
 * Supabase client acting AS THE SIGNED-IN USER. Every query through it is
 * subject to row-level security, so it can only ever see what that user may
 * see. Use this for all reads in pages.
 */
export async function supabaseAsUser() {
  const cookieStore = await cookies();
  return createServerClient(env.supabaseUrl(), env.supabasePublishableKey(), {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a Server Component: cookies can't be set there; proxy.ts refreshes the session.
        }
      },
    },
  });
}

/**
 * The signed-in user, or a redirect to the login page. Someone with two-step sign-in on (ADR-058) whose session hasn't
 * entered the code yet goes to the code page first, then back here. Every page, server action and route that shows
 * or changes data calls this (directly or through clientAccess) before using the server connection.
 * Owners and managers of a workspace that requires two-step sign-in (ADR-059) but who haven't entered a code go to
 * "Your account" to set it up; `requiredBy` lists those workspaces.
 * `allowSecondStepPending` is only for the code page itself; `allowTwoStepSetup` only for the account page and its actions.
 */
export async function requireUser(opts: { allowSecondStepPending?: boolean; allowTwoStepSetup?: boolean } = {}) {
  const supabase = await supabaseAsUser();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) redirect("/login");
  const aal = await sessionAal(supabase);
  const secondStepPending = needsSecondStep(data.user.factors, aal);
  if (secondStepPending && !opts.allowSecondStepPending) {
    const path = safeNext((await headers()).get(PATH_HEADER), "");
    redirect(path && path !== "/app" ? `/login/two-step?next=${encodeURIComponent(path)}` : "/login/two-step");
  }
  let requiredBy: string[] = [];
  if (aal !== "aal2" && !secondStepPending) {
    const { data: names } = await supabase.rpc("two_step_requiring_workspaces");
    requiredBy = ((names ?? []) as unknown[]).map(String);
    if (requiredBy.length && !opts.allowTwoStepSetup) redirect("/account?ts=required#two-step");
  }
  return { supabase, user: data.user, secondStepPending, aal, requiredBy };
}

/** The level of the session's access token (the one getUser has just accepted). */
async function sessionAal(supabase: Awaited<ReturnType<typeof supabaseAsUser>>): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return tokenAal(data.session?.access_token);
}
