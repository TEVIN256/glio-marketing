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
 * `allowSecondStepPending` is only for the code page itself.
 */
export async function requireUser(opts: { allowSecondStepPending?: boolean } = {}) {
  const supabase = await supabaseAsUser();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) redirect("/login");
  const secondStepPending = needsSecondStep(data.user.factors, await sessionAal(supabase));
  if (secondStepPending && !opts.allowSecondStepPending) {
    const path = safeNext((await headers()).get(PATH_HEADER), "");
    redirect(path && path !== "/app" ? `/login/two-step?next=${encodeURIComponent(path)}` : "/login/two-step");
  }
  return { supabase, user: data.user, secondStepPending };
}

/** The level of the session's access token (the one getUser has just accepted). */
async function sessionAal(supabase: Awaited<ReturnType<typeof supabaseAsUser>>): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return tokenAal(data.session?.access_token);
}
