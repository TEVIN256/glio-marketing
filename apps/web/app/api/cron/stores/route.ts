import { type NextRequest, NextResponse } from "next/server";
import { addDays, todayIn } from "@glio/core";
import { cronAuthorized } from "@/lib/cron-auth";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { serverDb } from "@/lib/server-db";
import { syncClientStore } from "@/lib/store";

export const maxDuration = 60;

/**
 * Daily store-sales job (vercel.json, 05:30 UTC = 08:30 Riyadh), separate from the main daily job
 * because a busy store needs ~1 Zid request per 100 orders per day (WAKE UP: ~3 a day, ~2 s each).
 * For each connected Zid store, within a shared ~50 s budget: days of the last 30 with no figures
 * first, then the others newest first (later cancellations and refunds). Only Vercel Cron may call it.
 */
export async function GET(request: NextRequest) {
  if (!cronAuthorized(request.headers.get("authorization"), env.cronSecret())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!env.zidConfigured()) return NextResponse.json({ stores: [], skipped: "ZID_NOT_CONFIGURED" });
  const startedAt = Date.now();
  const db = serverDb();
  const yesterday = addDays(todayIn("Asia/Riyadh"), -1);
  const rows = await db.query("select workspace_id, client_id from public.store_connections where platform = 'zid' and status = 'active' order by last_synced_at nulls first");
  const stores: Array<{ client: string; ok: boolean; days?: number; remaining?: number; code?: string }> = [];
  for (let i = 0; i < rows.length; i++) {
    const left = 50_000 - (Date.now() - startedAt);
    if (left < 3_000) {
      stores.push({ client: rows[i]!.client_id, ok: false, code: "NO_TIME_LEFT" });
      continue;
    }
    const budget = Math.floor(left / (rows.length - i));
    try {
      const r = await syncClientStore(db, rows[i]!.workspace_id, rows[i]!.client_id, addDays(yesterday, -29), yesterday, budget);
      stores.push({ client: rows[i]!.client_id, ok: true, days: r.days, remaining: r.remaining });
    } catch (err) {
      stores.push({ client: rows[i]!.client_id, ok: false, code: describeError(err).code });
    }
  }
  console.info(JSON.stringify({ event: "daily_store_job", stores }));
  return NextResponse.json({ stores });
}
