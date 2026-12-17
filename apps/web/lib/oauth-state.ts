import { randomBytes, timingSafeEqual } from "node:crypto";

/**
 * OAuth "state" for connecting an ad platform. The random state goes to the
 * platform and back; the same value plus the workspace and client being
 * connected is kept in a short-lived httpOnly cookie. On return, the two must
 * match (stops another site from completing a connection in your session).
 */
export const TIKTOK_OAUTH_COOKIE = "glio_tiktok_oauth";
export const ZID_OAUTH_COOKIE = "glio_zid_oauth";
export const SALLA_OAUTH_COOKIE = "glio_salla_oauth";
export const SNAPCHAT_OAUTH_COOKIE = "glio_snapchat_oauth";
export const META_OAUTH_COOKIE = "glio_meta_oauth";
export const GOOGLE_OAUTH_COOKIE = "glio_google_oauth";
// Long enough to read TikTok's permission page (and switch accounts) without rushing.
export const OAUTH_MAX_AGE_SECONDS = 1800;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PendingConnection {
  state: string;
  ws: string;
  client: string;
  iat: number; // ms since epoch
  /** Zid only (ADR-079): which Zid app the permission page belongs to, so the callback uses its keys. */
  app?: "private" | "market";
}

export function newPendingConnection(
  ws: string, client: string, now = Date.now(), app?: "private" | "market",
): { state: string; cookie: string } {
  if (!UUID.test(ws) || !UUID.test(client)) throw new Error("Invalid workspace or client id");
  const state = randomBytes(24).toString("base64url");
  const pending: PendingConnection = { state, ws, client, iat: now, ...(app ? { app } : {}) };
  return { state, cookie: Buffer.from(JSON.stringify(pending)).toString("base64url") };
}

/** The pending connection if the cookie is valid, fresh, and its state equals the returned one; otherwise null. */
export function readPendingConnection(
  cookie: string | undefined, returnedState: string | null | undefined, now = Date.now(),
): PendingConnection | null {
  if (!cookie || !returnedState) return null;
  let p: Partial<PendingConnection>;
  try {
    p = JSON.parse(Buffer.from(cookie, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof p.state !== "string" || typeof p.ws !== "string" || typeof p.client !== "string" || typeof p.iat !== "number") return null;
  if (!UUID.test(p.ws) || !UUID.test(p.client)) return null;
  if (p.app !== undefined && p.app !== "private" && p.app !== "market") return null;
  if (now - p.iat > OAUTH_MAX_AGE_SECONDS * 1000 || p.iat > now + 60_000) return null;
  if (!sameState(p.state, returnedState)) return null;
  return p as PendingConnection;
}

function sameState(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Activation from the Zid App Market (ADR-079): nobody is signed in yet and no client is chosen, so the
 * cookie carries only the state. Path "/integrations/zid" like the connect cookie, but a different name.
 */
export const ZID_INSTALL_COOKIE = "glio_zid_install";
/** The one-time key of a pending install (only its SHA-256 is stored), kept while the merchant signs up. */
export const ZID_INSTALL_KEY_COOKIE = "glio_zid_key";
export const ZID_INSTALL_KEY_MAX_AGE_SECONDS = 7 * 86_400;

export function newZidInstallState(now = Date.now()): { state: string; cookie: string } {
  const state = randomBytes(24).toString("base64url");
  return { state, cookie: Buffer.from(JSON.stringify({ kind: "zid_install", state, iat: now })).toString("base64url") };
}

export function readZidInstallState(cookie: string | undefined, returnedState: string | null | undefined, now = Date.now()): boolean {
  if (!cookie || !returnedState) return false;
  let p: { kind?: unknown; state?: unknown; iat?: unknown };
  try {
    p = JSON.parse(Buffer.from(cookie, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (p.kind !== "zid_install" || typeof p.state !== "string" || typeof p.iat !== "number") return false;
  if (now - p.iat > OAUTH_MAX_AGE_SECONDS * 1000 || p.iat > now + 60_000) return false;
  return sameState(p.state, returnedState);
}
