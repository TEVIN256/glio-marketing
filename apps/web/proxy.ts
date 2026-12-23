import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { buildCsp, newNonce } from "./lib/csp";
import { PATH_HEADER } from "./lib/two-step";

/**
 * Runs before every page: refreshes the Supabase session cookie and sends
 * signed-out visitors to /login, except on the public website pages. Pages still check the user themselves
 * (requireUser); this is not the security boundary, RLS is.
 */
// /api/cron: no user session; each cron route checks CRON_SECRET itself.
// /s: read-only report share links (the token in the URL is the access check).
// Zid App Market (ADR-079): a merchant activating GLIO isn't signed in yet. /integrations/zid/install starts
// Zid's permission page, the callback exchanges the code (the "Connect Zid store" journey there still checks
// the signed-in user itself), setup offers sign-up or sign-in; /api/zid/events checks its header secret.
const PUBLIC_PREFIXES = ["/s", "/login", "/auth/callback", "/auth/confirm", "/u", "/api/unsubscribe", "/privacy", "/terms", "/support", "/api/cron",
  "/api/zid/events", "/api/zid/orders", "/integrations/zid/install", "/integrations/zid/callback", "/integrations/zid/setup"];

/** The company website (home, privacy, terms, support) and the sign-in pages are public. */
export function isPublicPath(pathname: string): boolean {
  if (pathname === "/") return true;
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export async function proxy(request: NextRequest) {
  // A fresh script nonce for this page (ADR-078). Next.js reads it from the request's policy header
  // and puts it on its scripts; the browser gets the same policy on the response.
  const csp = buildCsp(newNonce(), process.env.NODE_ENV === "development");
  request.headers.set("content-security-policy", csp);
  const response = await session(request);
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

async function session(request: NextRequest): Promise<NextResponse> {
  // Tell pages which path was asked for, so the two-step code page can send people back (always overwritten here).
  request.headers.set(PATH_HEADER, (request.nextUrl.pathname + request.nextUrl.search).slice(0, 300));
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return response; // misconfigured: pages will report the missing variables

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        for (const [k, v] of Object.entries(headers ?? {})) response.headers.set(k, v);
      },
    },
  });

  let signedIn = false;
  try {
    const { data } = await supabase.auth.getClaims();
    signedIn = Boolean(data?.claims?.sub);
  } catch {
    signedIn = false;
  }

  if (!signedIn && !isPublicPath(request.nextUrl.pathname)) {
    const login = new URL("/login", request.url);
    const path = request.nextUrl.pathname + request.nextUrl.search;
    if (path !== "/" && path.length <= 300) login.searchParams.set("next", path);
    return NextResponse.redirect(login);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|css|js)$).*)"],
};
