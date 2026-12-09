import { DEMO_EXTERNAL_ID } from "@glio/connectors";
import { addDays, minorUnitDigits } from "@glio/core";
import type { SqlExecutor } from "./sql.ts";

/**
 * Daily alerts (ADR-063): after the morning refresh, look at every connected ad account for the day that just
 * ended (Riyadh) and record what needs attention. Rules only read stored rows; amounts stay exact minor units.
 *
 *  - sync_failing      the account's latest data refresh (not "today so far") failed.
 *  - delivery_stopped  it spent on at least 5 of the 7 days before, and nothing on the day.
 *  - spend_spike       it spent on at least 5 of the 7 days before, and on the day at least twice its daily
 *                      average over those 7 days, and at least 100 in its currency.
 *
 * The spend rules need GLIO's data for those 8 days to be complete (a succeeded refresh covering them, every
 * row's spend known); otherwise they say nothing rather than guess. One row per account, kind and day. An alert
 * that was already raised the day before is "continuing": recorded (with the day it started), not emailed again.
 */

export type AlertKind = "sync_failing" | "delivery_stopped" | "spend_spike";

export interface AlertDetails {
  /** sync_failing */
  error_code?: string | null;
  last_succeeded_at?: string | null;
  /** spend rules: the account's currency and exact minor-unit amounts */
  currency?: string;
  spend_minor?: string;
  prior_total_minor?: string;
  prior_days?: number;
  spent_days?: number;
  /** set when the same alert was raised the day before: the first day of the streak */
  since?: string;
}

export interface NewAlert {
  id: string;
  workspace_id: string;
  client_id: string;
  ad_account_id: string;
  kind: AlertKind;
  date: string;
  details: AlertDetails;
}

/** Days before an alert row is deleted. */
export const ALERT_RETENTION_DAYS = 90;
/** Minimum days with spend in the 7 before, for the spend rules to have a usual level to compare with. */
export const MIN_SPENT_DAYS = 5;
/** A spike is at least this many times the daily average of the 7 days before. */
export const SPIKE_FACTOR = 2n;
/** ...and at least this much in the account's currency (major units). */
export const SPIKE_MIN_MAJOR = 100n;

interface Candidate { account: Account; kind: AlertKind; details: AlertDetails }
interface Account { id: string; workspace_id: string; client_id: string; currency: string | null }

/** What the rules decide for one account's 8 days of spend (the 7 before `day`, then `day`). Pure; exported for tests. */
export function spendRules(
  prior: Array<bigint | null>, dayMinor: bigint | null, currency: string,
): Array<{ kind: "delivery_stopped" | "spend_spike"; details: AlertDetails }> {
  if (prior.length !== 7 || prior.some((v) => v === null) || dayMinor === null) return [];
  const known = prior as bigint[];
  const total = known.reduce((a, b) => a + b, 0n);
  const spentDays = known.filter((v) => v > 0n).length;
  if (spentDays < MIN_SPENT_DAYS) return [];
  const details: AlertDetails = {
    currency, spend_minor: String(dayMinor), prior_total_minor: String(total), prior_days: 7, spent_days: spentDays,
  };
  if (dayMinor === 0n) return [{ kind: "delivery_stopped", details }];
  const minimum = SPIKE_MIN_MAJOR * 10n ** BigInt(minorUnitDigits(currency));
  // day >= 2 x (total / 7)  <=>  day x 7 >= 2 x total (exact, no rounding)
  if (dayMinor * 7n >= SPIKE_FACTOR * total && dayMinor >= minimum) return [{ kind: "spend_spike", details }];
  return [];
}

export async function detectAlerts(db: SqlExecutor, args: { day: string }): Promise<NewAlert[]> {
  const { day } = args;
  const first = addDays(day, -7);
  const accounts = (await db.query(
    `select id, workspace_id, client_id, currency from public.ad_accounts
     where status = 'active' and external_id <> $1 order by id`,
    [DEMO_EXTERNAL_ID],
  )) as Account[];
  if (accounts.length === 0) return [];
  const ids = accounts.map((a) => a.id);

  // Latest refresh per account, and its last success.
  const latest = await db.query(
    `select distinct on (ad_account_id) ad_account_id, status, error_code,
            (select max(s.finished_at) from public.sync_runs s
              where s.ad_account_id = r.ad_account_id and s.status = 'succeeded' and s.kind <> 'intraday') as last_succeeded_at
     from public.sync_runs r
     where r.ad_account_id = any($1::uuid[]) and r.kind <> 'intraday' and r.status <> 'running'
     order by ad_account_id, started_at desc`,
    [ids],
  );
  // Which accounts have succeeded refreshes reaching over all 8 days.
  const covered = new Set((await db.query(
    `select ad_account_id from public.sync_runs
     where ad_account_id = any($1::uuid[]) and status = 'succeeded' and kind <> 'intraday'
     group by ad_account_id having min(date_from) <= $2::date and max(date_to) >= $3::date`,
    [ids, first, day],
  )).map((r) => r.ad_account_id as string));
  // Spend per account and day (campaign rows, like the dashboard); "known" only when every row has a spend.
  const spend = await db.query(
    `select ad_account_id, date::text as date, count(*)::int as n, count(spend_minor)::int as n_spend,
            coalesce(sum(spend_minor), 0)::text as spend, count(distinct currency)::int as currencies, max(currency) as currency
     from public.metric_daily
     where ad_account_id = any($1::uuid[]) and level = 'campaign' and date between $2::date and $3::date
     group by ad_account_id, date`,
    [ids, first, day],
  );

  const candidates: Candidate[] = [];
  for (const a of accounts) {
    const run = latest.find((r) => r.ad_account_id === a.id);
    if (run?.status === "failed") {
      candidates.push({ account: a, kind: "sync_failing", details: {
        error_code: run.error_code ?? null,
        last_succeeded_at: run.last_succeeded_at ? new Date(run.last_succeeded_at).toISOString() : null,
      } });
      continue; // the day's data may be incomplete: no spend rules
    }
    if (!covered.has(a.id)) continue;
    const rows = spend.filter((r) => r.ad_account_id === a.id);
    if (rows.some((r) => r.currencies > 1)) continue;
    const currency = (rows[0]?.currency as string | undefined)?.trim() ?? a.currency;
    if (!currency || rows.some((r) => (r.currency as string).trim() !== currency)) continue;
    // No rows for a covered day = no delivery that day.
    const on = (d: string): bigint | null => {
      const r = rows.find((x) => x.date === d);
      return !r ? 0n : r.n_spend < r.n ? null : BigInt(r.spend);
    };
    const prior = Array.from({ length: 7 }, (_, i) => on(addDays(first, i)));
    for (const hit of spendRules(prior, on(day), currency)) candidates.push({ account: a, ...hit });
  }

  const created: NewAlert[] = [];
  for (const c of candidates) {
    // The same alert yesterday: this is a continuing one (keep its first day, don't email again).
    const [before] = await db.query(
      "select date::text as date, details from public.client_alerts where ad_account_id = $1 and kind = $2 and date = $3::date",
      [c.account.id, c.kind, addDays(day, -1)],
    );
    const details: AlertDetails = before ? { ...c.details, since: (before.details?.since as string | undefined) ?? before.date } : c.details;
    const [row] = await db.query(
      `insert into public.client_alerts (workspace_id, client_id, ad_account_id, kind, date, details, notified_at)
       values ($1, $2, $3, $4, $5::date, $6, case when $7 then now() end)
       on conflict (ad_account_id, kind, date) do nothing
       returning id, workspace_id, client_id, ad_account_id, kind, date::text as date, details`,
      [c.account.workspace_id, c.account.client_id, c.account.id, c.kind, day, JSON.stringify(details), Boolean(before)],
    );
    if (row) created.push(row as NewAlert);
  }
  await db.query("delete from public.client_alerts where date < $1::date", [addDays(day, -ALERT_RETENTION_DAYS)]);
  return created;
}
