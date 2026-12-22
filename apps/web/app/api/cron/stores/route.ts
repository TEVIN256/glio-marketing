import { type NextRequest, NextResponse } from "next/server";
import { addDays, todayIn } from "@glio/core";
import { detectStoreAlerts, workspacesWithEndedPlan } from "@glio/sync";
import { cronAuthorized } from "@/lib/cron-auth";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { notifyAlerts } from "@/lib/notify-run";
import { serverDb } from "@/lib/server-db";
import { storePlatformConfigured, syncClientStore } from "@/lib/store";

export const maxDuration = 60;
const SYNC_BUDGET_MS = 40_000;

/**
 * Daily store-sales job (vercel.json, 05:30 UTC = 08:30 Riyadh), separate from the main daily job
 * because a busy store needs ~1 Zid request per 100 orders (Salla: per 30) per day (WAKE UP: ~3 a day, ~2 s each).
 * For each connected Zid or Salla store whose app keys are set (Salla's tokens are refreshed weekly here, ADR-073), within a shared ~40 s budget: days of the last 30 with no figures
 * first, then the others newest first (later cancellations and refunds). Then the store alerts for
 * yesterday (ADR-064) and their email (ad-account alerts were emailed by the daily job at 05:00).
 * Only Vercel Cron may call it.
 */
export async function GET(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), env.cronSecret())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const platforms = ["zid", "salla"].filter(storePlatformConfigured);
  if (platforms.length === 0) return NextResponse.json({ stores: [], skipped: "STORES_NOT_CONFIGURED" });
  const startedAt = Date.now();
  const db = serverDb();
  const yesterday = addDays(todayIn("Asia/Riyadh"), -1);
  // Workspaces paid through Zid whose plan ended are paused (ADR-079).
  const paused = await workspacesWithEndedPlan(db);
  const rows = (await db.query(
    "select workspace_id, client_id from public.store_connections where platform = any($1::text[]) and status = 'active' order by last_synced_at nulls first",
    [platforms],
  )).filter((r) => !paused.has(r.workspace_id as string));
  const stores: Array<{ client: string; ok: boolean; days?: number; remaining?: number; code?: string }> = [];
  for (let i = 0; i < rows.length; i++) {
    // 40 s for syncing (a day in progress can run a few seconds over), leaving time for the alerts and their email
    // within maxDuration: if Vercel stopped the request, no store alert would be recorded that day.
    const left = SYNC_BUDGET_MS - (Date.now() - startedAt);
    if (left < 3_000) {
      stores.push({ client: rows[i]!.client_id, ok: false, code: "NO_TIME_LEFT" });
      continue;
    }
    const budget = Math.floor(left / (rows.length - i));
    try {
      const r = await syncClientStore(db, rows[i]!.workspace_id, rows[i]!.client_id, addDays(yesterday, -29), yesterday, budget, { today: false });
      stores.push({ client: rows[i]!.client_id, ok: true, days: r.days, remaining: r.remaining });
    } catch (err) {
      stores.push({ client: rows[i]!.client_id, ok: false, code: describeError(err).code });
    }
  }
  let alerts: Record<string, unknown>;
  try {
    const created = await detectStoreAlerts(db, { day: yesterday });
    alerts = { created: created.length, kinds: created.map((a) => a.kind) };
  } catch (err) {
    alerts = { error: describeError(err).code };
  }
  const alertsNotified = (await notifyAlerts(todayIn("Asia/Riyadh"))).map((r) => ({ workspace: r.workspaceId, alerts: r.items, sent: r.sent, failed: r.failed, whatsappSent: r.whatsappSent, whatsappFailed: r.whatsappFailed, errors: r.errors }));
  console.info(JSON.stringify({ event: "daily_store_job", stores, alerts, alertsNotified }));
  return NextResponse.json({ stores, alerts, alertsNotified });
}
