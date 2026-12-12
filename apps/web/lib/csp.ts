/**
 * The page script policy (ADR-078). Every page gets a fresh random nonce from the proxy; Next.js
 * puts it on its own scripts, and the browser runs no other script: nothing inline, nothing from
 * another site, nothing injected by a bug. 'strict-dynamic' lets those scripts load Next's own
 * chunks. Styles stay open to inline (React style attributes are used throughout; styles can't run
 * code) plus Google Fonts' stylesheet; fonts from Google's font host; images from GLIO and inline
 * data (the two-step QR code). The browser talks only to GLIO itself.
 */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function buildCsp(nonce: string, dev = false): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}
