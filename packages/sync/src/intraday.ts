import type { HourlyMetricRow, ReportingConnector, DailyMetricRow } from "@glio/connectors";
import { decimalToMinor, minorUnitDigits } from "@glio/core";
import { type RetryOptions, defaultRetry, withRetry } from "./retry.ts";
import { type AdAccount, archivePayload } from "./run-sync.ts";
import type { SecretStore } from "./secrets.ts";
import type { SqlExecutor } from "./sql.ts";
import { clientValueSources } from "./value-sources.ts";

/**
 * Today so far (migration 0016, ADR-033): provisional per-campaign figures for one
 * day, as a day total (with purchase value) and per hour (without: TikTok has no
 * hourly purchase value). Fetched on demand, at most once per `minIntervalMinutes`
 * per account and day (concurrent viewers share one fetch). Every response is
 * archived like any other sync; the day's rows are replaced as a whole. Nothing
 * here touches metric_daily, reports or reconciliation.
 */

export const INTRADAY_MIN_INTERVAL_MINUTES = 10;

export interface IntradayDeps {
  db: SqlExecutor;
  connector: ReportingConnector;
  secrets: SecretStore;
  retry?: Partial<RetryOptions>;
}

export type IntradayResult =
  | { status: "fresh" } // fetched recently (or being fetched by someone else): nothing to do
  | { status: "refreshed"; rows: number }
  | { status: "failed"; errorCode: string };

export async function refreshIntraday(
  deps: IntradayDeps,
  args: { adAccountId: string; day: string; grains: Array<"day" | "hour">; minIntervalMinutes: number },
): Promise<IntradayResult> {
  const { db, connector, secrets } = deps;
  const retry: RetryOptions = { ...defaultRetry, ...deps.retry };

  // Claim this refresh (one per account+day per interval), or find one recent enough.
  const claim = await db.transaction(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext($1))", [`intraday|${args.adAccountId}|${args.day}`]);
    const [recent] = await q(
      `select 1 from public.sync_runs where ad_account_id = $1 and kind = 'intraday' and date_from = $2
         and status <> 'failed' and started_at > now() - ($3 || ' minutes')::interval limit 1`,
      [args.adAccountId, args.day, String(args.minIntervalMinutes)],
    );
    if (recent) return null;
    const [account] = await q(
      `select id, workspace_id, client_id, platform, external_id, currency from public.ad_accounts
       where id = $1 and status = 'active'`,
      [args.adAccountId],
    );
    if (!account) return null;
    const [run] = await q(
      `insert into public.sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to)
       values ($1, $2, $3, $4, 'intraday', $5, $5) returning id`,
      [account.workspace_id, account.client_id, account.id, account.platform, args.day],
    );
    return { account: account as AdAccount, runId: run!.id as string };
  });
  if (!claim) return { status: "fresh" };
  const { account, runId } = claim;

  let accessToken = "";
  let pages = 0;
  try {
    if (!account.currency) throw Object.assign(new Error("Ad account currency is unknown"), { code: "missing_currency" });
    const [cred] = await db.query("select secret_ref from public.ad_account_credentials where ad_account_id = $1", [account.id]);
    if (!cred) throw Object.assign(new Error("Ad account has no stored credentials"), { code: "not_connected" });
    accessToken = await secrets.get(cred.secret_ref);
    const valueSources = await clientValueSources(db, account.client_id);

    const collected: Array<{ grain: "day" | "hour"; row: DailyMetricRow & { hour?: number }; payloadId: number }> = [];
    // Snapchat: DAY reports need a finished day, so today's day totals are summed from the hours.
    const dayFromHours = Boolean(connector.intradayDayFromHours) && args.grains.includes("day");
    const fetchGrains: Array<"day" | "hour"> = dayFromHours ? ["hour"] : args.grains;
    for (const grain of fetchGrains) {
      let page = 1;
      let total = 1;
      do {
        const req = { accessToken, externalAccountId: account.external_id, page };
        const result = grain === "day"
          ? await withRetry(() => connector.fetchDailyReportPage({ ...req, dateFrom: args.day, dateTo: args.day, valueSources }), retry)
          : await withRetry(() => {
              if (!connector.fetchHourlyReportPage) throw Object.assign(new Error("No hourly reports"), { code: "unsupported" });
              return connector.fetchHourlyReportPage({ ...req, day: args.day });
            }, retry);
        pages++;
        const payloadId = await archivePayload(db.query, account, runId, result);
        for (const row of result.rows as Array<DailyMetricRow | HourlyMetricRow>) {
          if (row.date !== args.day) throw Object.assign(new Error(`Platform returned ${row.date}, not ${args.day}`), { code: "bad_data" });
          collected.push({ grain, row, payloadId });
        }
        total = result.totalPages;
        page++;
      } while (page <= total);
    }

    const currency = account.currency;
    if (dayFromHours) {
      const hours = collected.filter((c) => c.grain === "hour");
      const byCampaign = new Map<string, typeof hours>();
      for (const h of hours) byCampaign.set(h.row.entityId, [...(byCampaign.get(h.row.entityId) ?? []), h]);
      for (const [entityId, list] of byCampaign) {
        const sumMoney = (pick: (r: DailyMetricRow) => string | null | undefined) => {
          const vals = list.map((x) => pick(x.row)).filter((v): v is string => v !== null && v !== undefined);
          return vals.length === 0 ? null : minorToDecimal(vals.reduce((a, v) => a + decimalToMinor(v, currency), 0n), currency);
        };
        const sumInt = (pick: (r: DailyMetricRow) => number | null) => {
          const vals = list.map((x) => pick(x.row)).filter((v): v is number => v !== null);
          return vals.length === 0 ? null : vals.reduce((a, v) => a + v, 0);
        };
        const conv = list.map((x) => x.row.conversions).filter((v): v is string => v !== null);
        collected.push({
          grain: "day",
          payloadId: list[0]!.payloadId,
          row: {
            level: "campaign", entityId, entityName: list[0]!.row.entityName, date: args.day,
            spend: sumMoney((r) => r.spend), impressions: sumInt((r) => r.impressions), clicks: sumInt((r) => r.clicks),
            conversions: conv.length === 0 ? null : String(conv.reduce((a, v) => a + Number(v), 0)),
            purchaseValue: sumMoney((r) => r.purchaseValue),
          },
        });
      }
      if (!args.grains.includes("hour")) collected.splice(0, collected.length, ...collected.filter((c) => c.grain === "day"));
    }
    const minor = (v: string | null) => (v === null ? null : decimalToMinor(v, currency).toString());
    const rows = await db.transaction(async (q) => {
      await q("delete from public.metric_intraday where ad_account_id = $1 and day = $2 and grain = any($3::text[])",
        [account.id, args.day, args.grains]);
      for (const { grain, row, payloadId } of collected) {
        await q(
          `insert into public.metric_intraday
             (workspace_id, client_id, ad_account_id, platform, entity_id, entity_name, day, grain, hour, currency,
              spend_minor, impressions, clicks, conversions, purchase_value_minor, app_purchase_value_minor, shop_revenue_minor,
              raw_payload_id, sync_run_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $18, $19, $16, $17)
           on conflict (ad_account_id, entity_id, day, grain, hour) do nothing`,
          [account.workspace_id, account.client_id, account.id, account.platform, row.entityId, row.entityName, args.day,
            grain, grain === "hour" ? (row.hour ?? 0) : 0, currency, minor(row.spend), row.impressions, row.clicks,
            row.conversions, minor(row.purchaseValue), payloadId, runId,
            minor(row.appPurchaseValue ?? null), minor(row.shopRevenue ?? null)],
        );
      }
      await q("update public.sync_runs set status = 'succeeded', pages_fetched = $2, rows_written = $3, finished_at = now() where id = $1",
        [runId, pages, collected.length]);
      return collected.length;
    });
    return { status: "refreshed", rows };
  } catch (err) {
    const raw = (err as { code?: unknown })?.code;
    const code = typeof raw === "string" && /^[A-Za-z0-9_]{1,40}$/.test(raw) ? raw : "internal_error";
    const message = (err instanceof Error ? err.message : String(err));
    await db.query(
      "update public.sync_runs set status = 'failed', pages_fetched = $2, error_code = $3, error_message = $4, finished_at = now() where id = $1",
      [runId, pages, code, accessToken ? message.split(accessToken).join("[redacted]") : message],
    );
    return { status: "failed", errorCode: code };
  }
}

/** 12345n SAR -> "123.45" (exact, for re-entering a summed amount into the same path as platform values). */
function minorToDecimal(v: bigint, currency: string): string {
  const digits = minorUnitDigits(currency);
  if (digits === 0) return v.toString();
  const t = v.toString().padStart(digits + 1, "0");
  return `${t.slice(0, -digits)}.${t.slice(-digits)}`;
}

