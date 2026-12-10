import type { SqlExecutor } from "@glio/sync";

/**
 * Invite-only sign-up (ADR-076): an account can be created through GLIO only
 * for an email with an open invitation, unless an operator has reopened
 * sign-up (platform_config.open_signup). The database refuses new workspaces
 * the same way, so an account made around this page can see nothing.
 */
export async function mayCreateAccount(db: SqlExecutor, email: string): Promise<boolean> {
  try {
    return await allowed(db, email);
  } catch (err) {
    // Fail closed: no sign-up while the check cannot run.
    console.error(JSON.stringify({ event: "sign_up_gate_failed", code: (err as { code?: string }).code ?? null }));
    return false;
  }
}

async function allowed(db: SqlExecutor, email: string): Promise<boolean> {
  const [row] = await db.query(
    `select coalesce((select open_signup from public.platform_config limit 1), false)
         or exists (select 1 from public.invitations
                     where email = lower($1) and accepted_at is null and revoked_at is null and expires_at > now()) as allowed`,
    [email.trim()],
  ) as Array<{ allowed: boolean }>;
  return row?.allowed === true;
}
