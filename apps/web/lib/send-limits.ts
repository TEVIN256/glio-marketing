import type { SqlExecutor } from "@glio/sync";

/**
 * Limits on emails a person can make GLIO send (ADR-076), so a workspace
 * cannot be used to flood inboxes. Counted from rows GLIO itself writes.
 */
export const INVITES_PER_WORKSPACE_PER_DAY = 20;
export const INVITE_RESEND_MINUTES = 10;
export const REPORT_SEND_MINUTES = 10;
export const MANUAL_REPORT_EMAILS_PER_WORKSPACE_PER_DAY = 200;

export type InviteLimit = "ok" | "invite_daily_limit" | "invite_too_soon";

/** Invites created in this workspace in the last 24 hours decide whether one more may go out. */
export function inviteLimit(recent: Array<{ email: string; created_at: Date | string }>, email: string, now: Date = new Date()): InviteLimit {
  const since = (mins: number) => now.getTime() - mins * 60_000;
  const last24h = recent.filter((r) => new Date(r.created_at).getTime() > since(24 * 60));
  if (last24h.length >= INVITES_PER_WORKSPACE_PER_DAY) return "invite_daily_limit";
  if (last24h.some((r) => r.email === email && new Date(r.created_at).getTime() > since(INVITE_RESEND_MINUTES))) return "invite_too_soon";
  return "ok";
}

export async function checkInviteLimit(db: SqlExecutor, workspaceId: string, email: string): Promise<InviteLimit> {
  const rows = await db.query(
    `select email, created_at from public.invitations
      where workspace_id = $1 and created_at > now() - interval '24 hours'`,
    [workspaceId],
  ) as Array<{ email: string; created_at: Date }>;
  return inviteLimit(rows, email);
}

/** Refuses "send now" for a client sent manually in the last few minutes, or a workspace over its daily cap. */
export async function checkManualReportLimit(db: SqlExecutor, workspaceId: string, clientId: string, recipients: number): Promise<void> {
  const [row] = await db.query(
    `select count(*) filter (where client_id = $2 and created_at > now() - make_interval(mins => $3))::int as client_recent,
            count(*)::int as workspace_day
       from public.report_deliveries
      where workspace_id = $1 and trigger = 'manual' and created_at > now() - interval '24 hours'`,
    [workspaceId, clientId, REPORT_SEND_MINUTES],
  ) as Array<{ client_recent: number; workspace_day: number }>;
  if ((row?.client_recent ?? 0) > 0) throw Object.assign(new Error("Report sent a few minutes ago"), { code: "REPORT_SENT_RECENTLY" });
  if ((row?.workspace_day ?? 0) + recipients > MANUAL_REPORT_EMAILS_PER_WORKSPACE_PER_DAY) {
    throw Object.assign(new Error("Daily report email limit reached"), { code: "REPORT_DAILY_LIMIT" });
  }
}
