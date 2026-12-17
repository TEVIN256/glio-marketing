import { type NextRequest, NextResponse } from "next/server";
import { DEMO_EXTERNAL_ID } from "@glio/connectors";
import { addDays, todayIn } from "@glio/core";
import { ClaudeCommentaryModel, ResendMailer, runScheduledReports } from "@glio/reports";
import { VaultSecretStore, detectAlerts, purgeExpiredData, purgeExpiredPendingConnections, purgeExpiredZidInstalls, suggestForClients, workspacesWithEndedPlan } from "@glio/sync";
import { cronAuthorized } from "@/lib/cron-auth";
import { notifyAlerts, notifyApprovals, notifyExpiringTokens } from "@/lib/notify-run";
import { runOnboardingChecks } from "@/lib/onboarding";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { serverDb } from "@/lib/server-db";
import { configuredAdPlatforms, syncClientAds } from "@/lib/tiktok-sync";

export const maxDuration = 60;

/**
 * Daily job (vercel.json, 05:00 UTC = 08:00 Riyadh). Only Vercel Cron (with CRON_SECRET) may call it.
 *  1. Refresh the last 7 days of ad data (TikTok, Snapchat, Meta, Google Ads) for clients with connected (non-demo) accounts.
 *     (Store sales have their own job, /api/cron/stores.)
 *  1c. Daily alerts (ADR-063): failed refresh, spending stopped, spend jump, for yesterday; emailed in step 3.
 *  2. Run GLIO's suggestion rules for every client (proposals only; nothing is applied).
 *  3. Email owners/managers about requests waiting for approval (each announced once), and about ad
 *     connections whose token expires within 7 days (each token once, ADR-047).
 *  4. Email the scheduled reports that are due.
 *  5. Onboarding checks for clients still onboarding (rows only move up, ADR-049).
 * Each step is isolated: one failing doesn't stop the next.
 */
export async function GET(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), env.cronSecret())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const db = serverDb();
  const today = todayIn("Asia/Riyadh");
  const yesterday = addDays(today, -1);
  const result: Record<string, unknown> = { today };
  // Workspaces paid through Zid whose plan ended are paused: no syncing, reports or suggestions (ADR-079).
  const paused = await workspacesWithEndedPlan(db).catch(() => new Set<string>());
  if (paused.size) result.paused = paused.size;

  // 1. Refresh connected accounts
  const refreshed: Array<{ client: string; ok: boolean; code?: string }> = [];
  const platforms = configuredAdPlatforms();
  if (platforms.length > 0) {
    const clients = await db.query(
      `select distinct workspace_id, client_id from public.ad_accounts
       where platform = any($2::text[]) and status = 'active' and external_id <> $1`,
      [DEMO_EXTERNAL_ID, platforms],
    );
    for (const c of clients) {
      if (paused.has(c.workspace_id)) continue;
      try {
        await syncClientAds(db, c.workspace_id, c.client_id, addDays(yesterday, -6), yesterday, "scheduled");
        refreshed.push({ client: c.client_id, ok: true });
      } catch (err) {
        refreshed.push({ client: c.client_id, ok: false, code: describeError(err).code });
      }
    }
  }
  result.refreshed = refreshed;

  // 1b. Store sales (Zid) run in their own job: /api/cron/stores (05:30 UTC).

  // 1c. Daily alerts, from what step 1 just stored (each account once per kind and day).
  try {
    const alerts = await detectAlerts(db, { day: yesterday });
    result.alerts = { created: alerts.length, kinds: alerts.map((a) => a.kind) };
  } catch (err) {
    result.alerts = { error: describeError(err).code };
  }

  // 2. Suggestions
  try {
    const clients = (await db.query("select id, workspace_id from public.clients")).filter((c) => !paused.has(c.workspace_id));
    const out = await suggestForClients({ db, secrets: new VaultSecretStore(db) }, { clientIds: clients.map((c) => c.id), yesterday });
    result.suggestions = { created: out.reduce((n, r) => n + r.created.length, 0), errors: out.filter((r) => r.error).length };
  } catch (err) {
    result.suggestions = { error: describeError(err).code };
  }

  // 3. Approval notifications
  result.notified = (await notifyApprovals()).map((r) => ({ workspace: r.workspaceId, items: r.items, sent: r.sent, failed: r.failed }));
  result.alertsNotified = (await notifyAlerts(today)).map((r) => ({ workspace: r.workspaceId, alerts: r.items, sent: r.sent, failed: r.failed, whatsappSent: r.whatsappSent, whatsappFailed: r.whatsappFailed, errors: r.errors }));
  result.expiring = (await notifyExpiringTokens()).map((r) => ({ workspace: r.workspaceId, accounts: r.items, sent: r.sent, failed: r.failed }));

  // 4. Scheduled report emails
  if (env.emailConfigured()) {
    try {
      result.reports = await runScheduledReports(
        {
          db, mailer: new ResendMailer(env.resendApiKey()),
          model: env.anthropicConfigured() ? new ClaudeCommentaryModel() : null,
          from: env.reportsFrom(), replyTo: env.reportsReplyTo(), appUrl: env.appUrl(),
          skipWorkspace: (workspaceId) => paused.has(workspaceId),
          refresh: async ({ workspaceId, clientId, period }) => {
            if (configuredAdPlatforms().length > 0) await syncClientAds(db, workspaceId, clientId, period.from, period.to);
          },
        },
        today,
      );
    } catch (err) {
      result.reports = { error: describeError(err).code };
    }
  } else {
    result.reports = { error: "RESEND_NOT_CONFIGURED" };
  }

  // 5. Retention: delete personal data past its retention period (migration 0013)
  try {
    result.purged = {
      ...(await purgeExpiredData(db)),
      pending_ad_connections: await purgeExpiredPendingConnections({ db, secrets: new VaultSecretStore(db) }),
      zid_pending_installs: await purgeExpiredZidInstalls({ db, secrets: new VaultSecretStore(db) }),
    };
  } catch (err) {
    result.purged = { error: describeError(err).code };
  }

  // 5. Onboarding checks (open checklists only; each client isolated)
  try {
    const open = await db.query("select client_id from public.client_onboarding where completed_at is null");
    let changed = 0;
    for (const o of open) changed += (await runOnboardingChecks(db, o.client_id as string).catch(() => ({ changed: 0 }))).changed;
    result.onboarding = { clients: open.length, changed };
  } catch (err) {
    result.onboarding = { error: describeError(err).code };
  }

  console.info(JSON.stringify({ event: "daily_job", ...result }));

  return NextResponse.json(result);
}
