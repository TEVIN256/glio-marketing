import { randomBytes } from "node:crypto";
import type { SqlExecutor } from "@glio/sync";
import { hashShareToken, isShareToken } from "./shares.ts";

/**
 * One-click unsubscribe from a client's report emails. Every email carries its
 * own random link secret (only its SHA-256 is stored, on the delivery row).
 * The link works without an account and does not expire. Unsubscribing adds
 * the address to report_unsubscribes for that client; future sends skip it.
 */

export const newUnsubscribeToken = (): { token: string; hash: string } => {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashShareToken(token) };
};

/** "Subscribe again" undoes a mistake only: within this many hours of unsubscribing (ADR-077). */
export const RESUBSCRIBE_WINDOW_HOURS = 24;

export interface UnsubscribeLink {
  workspaceId: string;
  clientId: string;
  clientName: string;
  email: string;
  unsubscribed: boolean;
  /** Unsubscribed recently enough for the link to undo it. */
  canUndo: boolean;
}

/**
 * The address as shown on the link's page: "o•••@example.test". Emails get forwarded, and the
 * link alone shouldn't reveal the full address; the person recognises their own.
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "•••";
  return `${email[0]}•••${email.slice(at)}`;
}

/** What a link points at (null for a malformed or unknown link). */
export async function findUnsubscribeLink(db: SqlExecutor, token: string): Promise<UnsubscribeLink | null> {
  if (!isShareToken(token)) return null;
  const [row] = await db.query(
    `select d.workspace_id, d.client_id, c.name, d.recipient, u.unsubscribed_at is not null as unsubscribed,
            coalesce(u.unsubscribed_at > now() - make_interval(hours => $2), false) as can_undo
     from public.report_deliveries d join public.clients c on c.id = d.client_id
     left join public.report_unsubscribes u on u.client_id = d.client_id and u.email = d.recipient
     where d.unsubscribe_token_hash = $1`,
    [hashShareToken(token), RESUBSCRIBE_WINDOW_HOURS],
  );
  if (!row) return null;
  return {
    workspaceId: row.workspace_id, clientId: row.client_id, clientName: row.name, email: row.recipient,
    unsubscribed: row.unsubscribed, canUndo: row.can_undo,
  };
}

async function audit(db: SqlExecutor, link: UnsubscribeLink, action: string, via: string): Promise<void> {
  await db.query(
    `insert into public.audit_log (workspace_id, actor_kind, actor_label, action, entity_type, entity_id, metadata)
     values ($1, 'system', 'unsubscribe-link', $2, 'client', $3, $4)`,
    [link.workspaceId, action, link.clientId, JSON.stringify({ email: link.email, via })],
  );
}

/** Stop this client's report emails to the link's address. Idempotent. */
export async function unsubscribe(db: SqlExecutor, token: string, via: "page" | "one-click"): Promise<UnsubscribeLink | null> {
  const link = await findUnsubscribeLink(db, token);
  if (!link) return null;
  if (!link.unsubscribed) {
    const added = await db.query(
      `insert into public.report_unsubscribes (workspace_id, client_id, email) values ($1, $2, $3)
       on conflict do nothing returning email`,
      [link.workspaceId, link.clientId, link.email],
    );
    if (added.length > 0) await audit(db, link, "report.unsubscribed", via);
  }
  return { ...link, unsubscribed: true, canUndo: link.unsubscribed ? link.canUndo : true };
}

/**
 * Undo a recent unsubscribe with the same link. Only within RESUBSCRIBE_WINDOW_HOURS: a report
 * email may have been forwarded, and whoever holds it shouldn't be able to restart emails the
 * person stopped long ago. After that, support restores it on a written request from the address.
 */
export async function resubscribe(db: SqlExecutor, token: string): Promise<UnsubscribeLink | null> {
  const link = await findUnsubscribeLink(db, token);
  if (!link) return null;
  if (!link.unsubscribed) return link;
  const removed = await db.query(
    `delete from public.report_unsubscribes
      where client_id = $1 and email = $2 and unsubscribed_at > now() - make_interval(hours => $3) returning email`,
    [link.clientId, link.email, RESUBSCRIBE_WINDOW_HOURS],
  );
  if (removed.length === 0) return { ...link, canUndo: false };
  await audit(db, link, "report.resubscribed", "page");
  return { ...link, unsubscribed: false, canUndo: false };
}

/** Addresses that stopped this client's report emails. */
export async function unsubscribedEmails(db: SqlExecutor, clientId: string): Promise<Set<string>> {
  const rows = await db.query("select email from public.report_unsubscribes where client_id = $1", [clientId]);
  return new Set(rows.map((r) => r.email as string));
}
