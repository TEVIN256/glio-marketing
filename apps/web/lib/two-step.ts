/**
 * Two-step sign-in helpers (ADR-058). Plain module: no server imports, so tests and client components can use it.
 *
 * Supabase Auth marks a session 'aal1' after the password and 'aal2' after an authenticator code (the `aal` claim of
 * the access token). Someone with a verified authenticator app must reach 'aal2' before GLIO shows them anything;
 * the database enforces the same rule (session_mfa_ok).
 */

/** At most this many authenticator apps per person: a main one and a backup. */
export const MAX_AUTHENTICATORS = 2;

/** The header proxy.ts sets to the requested path, so requireUser can send people back after the code. */
export const PATH_HEADER = "x-glio-path";

export interface FactorLike {
  id: string;
  factor_type: string;
  status: string;
  friendly_name?: string | null;
  created_at?: string;
}

/** The person's confirmed authenticator apps, oldest first. */
export function verifiedAuthenticators<F extends FactorLike>(factors: F[] | null | undefined): F[] {
  return (factors ?? [])
    .filter((f) => f.factor_type === "totp" && f.status === "verified")
    .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
}

/**
 * The `aal` claim of an access token, or null if it can't be read. Only used on a token Supabase has just accepted
 * (requireUser calls getUser with it first), so decoding without verifying the signature is safe here.
 */
export function tokenAal(accessToken: string | null | undefined): string | null {
  const part = accessToken?.split(".")[1];
  if (!part) return null;
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { aal?: unknown };
    return typeof claims.aal === "string" ? claims.aal : null;
  } catch {
    return null;
  }
}

/**
 * True when the person has any confirmed second factor and this session hasn't used it yet. Any factor type counts,
 * like the database check (session_mfa_ok); GLIO itself only sets up authenticator apps.
 */
export function needsSecondStep(factors: FactorLike[] | null | undefined, aal: string | null): boolean {
  return (factors ?? []).some((f) => f.status === "verified") && aal !== "aal2";
}

/** The 6 digits of a code as typed ("123 456", "123-456", Arabic-Indic digits): null if it isn't 6 digits. */
export function cleanCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** The setup key in groups of four, easier to type into an app by hand. */
export function groupSecret(secret: string): string {
  return secret.replace(/\s/g, "").match(/.{1,4}/g)?.join(" ") ?? "";
}

/** A device name for the list: trimmed, one line, at most 40 characters; a default when empty. */
export function deviceName(input: unknown, fallback: string): string {
  const s = typeof input === "string" ? input.replace(/[\p{C}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40) : "";
  return s || fallback;
}
