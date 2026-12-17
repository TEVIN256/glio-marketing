import { type NextRequest, NextResponse } from "next/server";
import { ZidConnector } from "@glio/connectors";
import { env } from "@/lib/env";
import { OAUTH_MAX_AGE_SECONDS, ZID_INSTALL_COOKIE, newZidInstallState } from "@/lib/oauth-state";

/**
 * The App Market app's Redirection URL (https://www.glioagency.org/integrations/zid/install, ADR-079):
 * where Zid sends a merchant who pressed Activate. Zid's rule: OAuth starts at once, with no sign-up,
 * login or other page first. So this only sets the state cookie and opens Zid's permission page; the
 * merchant creates a GLIO account (or signs in) after the callback, with the store already verified.
 * (The private app keeps /integrations/zid/start.)
 */
export function GET(request: NextRequest) {
  if (!env.zidMarketConfigured()) return NextResponse.redirect(new URL("/integrations/zid/setup?e=ZID_NOT_CONFIGURED", request.url));
  const { state, cookie } = newZidInstallState();
  const res = NextResponse.redirect(ZidConnector.authorizationUrl({ clientId: env.zidMarketClientId(), redirectUri: env.zidRedirectUri(), state }));
  res.cookies.set(ZID_INSTALL_COOKIE, cookie, {
    httpOnly: true, secure: request.nextUrl.protocol === "https:", sameSite: "lax", path: "/integrations/zid", maxAge: OAUTH_MAX_AGE_SECONDS,
  });
  return res;
}
