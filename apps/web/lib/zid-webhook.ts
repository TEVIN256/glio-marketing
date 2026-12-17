import { timingSafeEqual } from "node:crypto";

/** The header Zid sends with App Market events (configured in the Partner Dashboard, ADR-079). */
export const ZID_WEBHOOK_HEADER = "x-glio-webhook-secret";

/** Constant-time comparison; a secret shorter than 32 characters (or unset) on GLIO's side accepts nothing. */
export function secretMatches(given: string | null, expected: string): boolean {
  if (!given || expected.length < 32) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
