import type { NextConfig } from "next";

/**
 * Browser security headers on every response (ADR-076). GLIO is never shown
 * inside another site's frame. The Content-Security-Policy (with a per-page
 * script nonce) is set by proxy.ts, ADR-078; no form-action rule there: sign-in
 * with TikTok, Zid and others leaves GLIO through a form.
 */
export const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  // pg loads optional native bindings dynamically; keep it out of the bundle.
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
