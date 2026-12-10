/**
 * GLIO operators: the people who run this GLIO install (ADR-076). Only they
 * see system-wide pages such as Setup diagnostics. Set in Vercel as
 * GLIO_OPERATOR_EMAILS, comma-separated. Unset means nobody.
 */
export function parseOperatorEmails(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => s.includes("@"));
}

/** True only for a signed-in person whose confirmed email is on the list. */
export function isOperator(user: { email?: string | null; email_confirmed_at?: string | null } | null | undefined, operators: string[]): boolean {
  if (!user?.email || !user.email_confirmed_at) return false;
  return operators.includes(user.email.trim().toLowerCase());
}
