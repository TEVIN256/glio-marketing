import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, service, superuser, user } from "@glio/db/test-harness";
import { addDays } from "@glio/core";
import { type SqlExecutor, DEFAULT_ALERT_SETTINGS, breakEvenRule, detectAlerts, detectStoreAlerts, marginBasisPoints, orderRules, spendRules } from "../src/index.ts";

/** Daily alerts (ADR-063). SYNTHETIC data only. */
let db: TestDb;
let exec: SqlExecutor;
let ws: string;
let client: string;
const DAY = "2026-12-08";

const account = async (ext: string, currency = "SAR") =>
  (await exec.query(
    `insert into ad_accounts (workspace_id, client_id, platform, external_id, name, currency, status)
     values ($1, $2, 'tiktok', $3, $4, $5, 'active') returning id`, [ws, client, ext, `Test Account ${ext}`, currency]))[0]!.id as string;

const run = async (acct: string, from: string, to: string, status = "succeeded", error: string | null = null, startedAt = "2026-12-09T05:00:00Z") =>
  (await exec.query(
    `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status, error_code, started_at, finished_at)
     values ($1, $2, $3, 'tiktok', 'scheduled', $4, $5, $6, $7, $8, $8) returning id`, [ws, client, acct, from, to, status, error, startedAt]))[0]!.id as string;

/** Spend per day (minor units) for the 8 days ending DAY; null = a row whose spend is unknown; undefined = no row. */
const spendRows = async (acct: string, perDay: Array<bigint | null | undefined>, currency = "SAR") => {
  const r = await run(acct, addDays(DAY, -30), DAY, "succeeded", null, "2026-12-01T05:00:00Z");
  const [raw] = await exec.query(
    `insert into raw_platform_payloads (workspace_id, client_id, ad_account_id, platform, endpoint, request_params, payload, payload_sha256, first_sync_run_id)
     values ($1, $2, $3::uuid, 'tiktok', '/test/', '{}', '{"test": true}', md5($3::uuid::text) || md5($3::uuid::text), $4) returning id`, [ws, client, acct, r]);
  for (let i = 0; i < perDay.length; i++) {
    const v = perDay[i];
    if (v === undefined) continue;
    await exec.query(
      `insert into metric_daily (workspace_id, client_id, ad_account_id, platform, level, entity_id, date, currency, spend_minor, raw_payload_id, sync_run_id)
       values ($1, $2, $3, 'tiktok', 'campaign', 'test-campaign', $4, $5, $6, $7, $8)`,
      [ws, client, acct, addDays(DAY, i - 7), currency, v === null ? null : String(v), raw!.id, r]);
  }
};

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (t, p) => db.as(service, (q) => q(t, p)), transaction: (fn) => db.as(service, fn) };
  const owner = await db.createUser("alerts-owner@example.test");
  ws = (await db.as(user(owner), (q) => q("select public.create_workspace('Test Agency AL', 'agency') as id")))[0]!.id;
  client = (await db.as(user(owner), (q) => q("insert into clients (workspace_id, name) values ($1, 'Test Client AL1') returning id", [ws])))[0]!.id;
});
afterAll(async () => {
  await db?.destroy();
});

const SAR = (major: number) => BigInt(major) * 100n;

describe("alert rules", () => {
  it("delivery stopped: spent on most of the 7 days before, nothing on the day", () => {
    const week = [SAR(100), SAR(120), 0n, SAR(90), SAR(110), SAR(100), SAR(95)];
    expect(spendRules(week, 0n, "SAR")).toEqual([{ kind: "delivery_stopped", details: {
      currency: "SAR", spend_minor: "0", prior_total_minor: "61500", prior_days: 7, spent_days: 6 } }]);
    expect(spendRules([0n, 0n, 0n, SAR(90), SAR(110), SAR(100), SAR(95)], 0n, "SAR")).toEqual([]); // only 4 days: no usual level
  });

  it("spike: at least twice the daily average and at least 100 in the currency, exactly", () => {
    const week = Array(7).fill(SAR(100)) as bigint[]; // average SAR 100
    expect(spendRules(week, SAR(200), "SAR").map((a) => a.kind)).toEqual(["spend_spike"]);
    expect(spendRules(week, SAR(200) - 1n, "SAR")).toEqual([]);
    const small = Array(7).fill(SAR(10)) as bigint[];
    expect(spendRules(small, SAR(99), "SAR")).toEqual([]); // 9.9x but under SAR 100
    expect(spendRules(small, SAR(100), "SAR").map((a) => a.kind)).toEqual(["spend_spike"]);
    expect(spendRules(Array(7).fill(1000n) as bigint[], 2000n, "KWD")).toEqual([]); // KWD has 3 decimals: 2.000 < 100
  });

  it("says nothing when any day's spend is unknown", () => {
    const week = [SAR(100), null, SAR(100), SAR(100), SAR(100), SAR(100), SAR(100)];
    expect(spendRules(week, 0n, "SAR")).toEqual([]);
    expect(spendRules(Array(7).fill(SAR(100)) as bigint[], null, "SAR")).toEqual([]);
  });
});

describe("detectAlerts (ADR-063)", () => {
  it("records each alert once per account and day, only from complete data", async () => {
    const stopped = await account("al-stopped");
    await spendRows(stopped, [SAR(100), SAR(120), SAR(80), SAR(100), SAR(90), SAR(110), SAR(100)]); // no row on the day
    const spike = await account("al-spike");
    await spendRows(spike, [...Array(7).fill(SAR(100)), SAR(450)]);
    const failing = await account("al-failing");
    await spendRows(failing, [...Array(7).fill(SAR(100)), 0n]);
    await run(failing, addDays(DAY, -6), DAY, "failed", "TIKTOK_UNAUTHORIZED");
    const partial = await account("al-partial");
    await spendRows(partial, [...Array(6).fill(SAR(100)), null, 0n]); // one row with unknown spend
    const quiet = await account("al-quiet");
    await spendRows(quiet, [...Array(7).fill(SAR(100)), SAR(110)]);
    // Synced only from the day before: not enough history.
    const fresh = await account("al-fresh");
    await run(fresh, addDays(DAY, -1), DAY);

    const created = await detectAlerts(exec, { day: DAY });
    const by = Object.fromEntries(created.map((a) => [a.ad_account_id, a]));
    expect(created).toHaveLength(3);
    expect(by[stopped]).toMatchObject({ kind: "delivery_stopped", date: DAY, details: { spend_minor: "0", prior_total_minor: "70000", spent_days: 7 } });
    expect(by[spike]).toMatchObject({ kind: "spend_spike", details: { currency: "SAR", spend_minor: "45000", prior_total_minor: "70000" } });
    expect(by[failing]).toMatchObject({ kind: "sync_failing", details: { error_code: "TIKTOK_UNAUTHORIZED" } });
    expect(by[failing]!.details.last_succeeded_at).toBe("2026-12-01T05:00:00.000Z");

    expect(await detectAlerts(exec, { day: DAY })).toEqual([]); // again: nothing new
    const [n] = await exec.query("select count(*)::int as n from client_alerts where workspace_id = $1", [ws]);
    expect(n!.n).toBe(3);
  });

  it("an alert that continues the next day is recorded with its first day but not emailed again; old alerts are deleted", async () => {
    const next = addDays(DAY, 1);
    const acct = (await exec.query("select id from ad_accounts where external_id = 'al-failing'"))[0]!.id;
    await run(acct, addDays(next, -6), next, "failed", "TIKTOK_UNAUTHORIZED", "2026-12-10T05:00:00Z");
    const created = await detectAlerts(exec, { day: next });
    const failing = created.find((a) => a.ad_account_id === acct)!;
    expect(failing.details.since).toBe(DAY);
    const [row] = await exec.query("select notified_at from client_alerts where id = $1", [failing.id]);
    expect(row!.notified_at).not.toBeNull(); // continuing: no second email

    await exec.query("update client_alerts set date = '2026-01-01' where id = $1", [failing.id]);
    await detectAlerts(exec, { day: next });
    expect(await exec.query("select id from client_alerts where id = $1", [failing.id])).toEqual([]);
  });

  it("a check missed for a day or two doesn't make a continuing alert look new", async () => {
    // The alert on DAY is the latest one left (the next day's row was deleted above): DAY+3 is still continuing.
    const later = addDays(DAY, 3);
    const acct = (await exec.query("select id from ad_accounts where external_id = 'al-failing'"))[0]!.id;
    await run(acct, addDays(later, -6), later, "failed", "TIKTOK_UNAUTHORIZED", "2026-12-12T05:00:00Z");
    const created = await detectAlerts(exec, { day: later });
    const failing = created.find((a) => a.ad_account_id === acct)!;
    expect(failing.details.since).toBe(DAY);
    const [row] = await exec.query("select notified_at from client_alerts where id = $1", [failing.id]);
    expect(row!.notified_at).not.toBeNull();
  });

  it("spend of an account whose day hasn't ended in its own time zone isn't judged yet", async () => {
    const acct = (await exec.query(
      `insert into ad_accounts (workspace_id, client_id, platform, external_id, name, currency, status, timezone)
       values ($1, $2, 'tiktok', 'al-la', 'Test Account al-la', 'SAR', 'active', 'America/Los_Angeles') returning id`, [ws, client]))[0]!.id as string;
    await spendRows(acct, [...Array(7).fill(SAR(100)), SAR(450)]);
    // 05:00 UTC on DAY+1 is still DAY evening in Los Angeles: the day's spend may grow.
    const early = await detectAlerts(exec, { day: DAY, now: new Date(`${addDays(DAY, 1)}T05:00:00Z`) });
    expect(early.filter((a) => a.ad_account_id === acct)).toEqual([]);
    const late = await detectAlerts(exec, { day: DAY, now: new Date(`${addDays(DAY, 1)}T09:00:00Z`) });
    expect(late.filter((a) => a.ad_account_id === acct).map((a) => a.kind)).toEqual(["spend_spike"]);
  });
});

/** Store alerts (ADR-064). Each store has its own synthetic client (one Zid store per client). */
const storeFor = async (
  name: string, orders: Array<number | undefined>,
  opts: { status?: string; error?: string | null; syncedHoursAgo?: number | null; connectedHoursAgo?: number; cancelledOnDay?: number } = {},
) => {
  const [c] = await exec.query("insert into clients (workspace_id, name) values ($1, $2) returning id", [ws, `Test Client ${name}`]);
  const [st] = await exec.query(
    `insert into store_connections (workspace_id, client_id, platform, external_store_id, name, currency, timezone, status, last_error_code,
                                    last_synced_at, connected_at)
     values ($1, $2, 'zid', $3, $4, 'SAR', 'Asia/Riyadh', $5, $6,
             case when $7::int is null then null else now() - make_interval(hours => $7::int) end, now() - make_interval(hours => $8::int))
     returning id`,
    [ws, c!.id, `st-${name}`, `Test Store ${name}`, opts.status ?? "active", opts.error ?? null,
      opts.syncedHoursAgo === undefined ? 2 : opts.syncedHoursAgo, opts.connectedHoursAgo ?? 24 * 30]);
  const [p] = await exec.query(
    `insert into store_payloads (workspace_id, client_id, connection_id, platform, endpoint, request_params, payload, payload_sha256)
     values ($1, $2, $3::uuid, 'zid', '/test/', '{}', '{"orders": []}', md5($3::uuid::text) || md5($3::uuid::text)) returning id`,
    [ws, c!.id, st!.id]);
  for (let i = 0; i < orders.length; i++) {
    const n = orders[i];
    if (n === undefined) continue;
    const cancelled = i === 7 ? opts.cancelledOnDay ?? 0 : 0;
    await exec.query(
      `insert into store_sales_daily (workspace_id, client_id, connection_id, platform, date, currency, orders, gross_sales_minor,
                                      cancelled_orders, refunded_orders, refunded_minor, partially_refunded_orders, net_sales_minor, raw_payload_id)
       values ($1, $2, $3, 'zid', $4, 'SAR', $5, $6, $7, 0, 0, 0, $6, $8)`,
      [ws, c!.id, st!.id, addDays(DAY, i - 7), n, String(n * 10000), cancelled, p!.id]);
  }
  return st!.id as string;
};

describe("store alert rules (ADR-064)", () => {
  it("orders stopped: orders every day of the 7 before (at least 35), none on the day", () => {
    const week = [10, 6, 5, 5, 4, 3, 2]; // 35
    expect(orderRules(week, { orders: 0, cancelled: 4 })).toEqual([{ kind: "orders_stopped", details: {
      prior_orders: 35, prior_days: 7, orders: 0, cancelled_orders: 4 } }]);
    expect(orderRules([10, 6, 5, 5, 4, 3, 1], { orders: 0, cancelled: 0 })).toEqual([]); // 34: too few to be sure
    expect(orderRules([20, 20, 0, 20, 20, 20, 20], { orders: 0, cancelled: 0 })).toEqual([]); // a day without orders before
    expect(orderRules(Array(7).fill(10) as number[], { orders: 1, cancelled: 0 }).map((a) => a.kind)).toEqual(["orders_dropped"]); // not stopped: dropped (ADR-068)
    expect(orderRules([10, 10, null, 10, 10, 10, 10], { orders: 0, cancelled: 0 })).toEqual([]); // a day not stored
    expect(orderRules(Array(7).fill(10) as number[], null)).toEqual([]);
  });
});

describe("detectStoreAlerts (ADR-064)", () => {
  it("finds stores not refreshing and orders stopping, from stored rows only", async () => {
    const stopped = await storeFor("ST1", [...Array(7).fill(10), 0], { cancelledOnDay: 3 });
    await storeFor("ST2", [...Array(7).fill(4), 0]); // 28 orders: too few
    await storeFor("ST3", [...Array(6).fill(10), undefined, 0]); // a day missing
    await storeFor("ST4", [...Array(7).fill(10), 9]); // healthy
    const reauth = await storeFor("ST5", [...Array(7).fill(10), 0], { status: "needs_reauth", error: "ZID_UNAUTHORIZED", syncedHoursAgo: 50 });
    const stale = await storeFor("ST6", [...Array(7).fill(10), undefined], { syncedHoursAgo: 48 });
    await storeFor("ST7", [], { syncedHoursAgo: null, connectedHoursAgo: 3 }); // just connected, first job not run yet
    const never = await storeFor("ST8", [], { syncedHoursAgo: null, connectedHoursAgo: 72 }); // connected 3 days ago, never refreshed

    const created = await detectStoreAlerts(exec, { day: DAY });
    const by = Object.fromEntries(created.map((a) => [a.store_connection_id, a]));
    expect(created.map((a) => a.ad_account_id)).toEqual([null, null, null, null]);
    expect(Object.keys(by).sort()).toEqual([stopped, reauth, stale, never].sort());
    expect(by[stopped]).toMatchObject({ kind: "orders_stopped", date: DAY, details: { prior_orders: 70, orders: 0, cancelled_orders: 3 } });
    expect(by[reauth]).toMatchObject({ kind: "store_sync_failing", details: { error_code: "ZID_UNAUTHORIZED", needs_reauth: true } });
    expect(by[stale]).toMatchObject({ kind: "store_sync_failing", details: { error_code: null, needs_reauth: false } });
    expect(Date.now() - Date.parse(by[stale]!.details.last_synced_at!)).toBeGreaterThan(47 * 3600_000);
    expect(by[never]).toMatchObject({ kind: "store_sync_failing", details: { last_synced_at: null } });

    expect(await detectStoreAlerts(exec, { day: DAY })).toEqual([]); // again: nothing new
    // The ad-account check doesn't touch store alerts, and vice versa.
    const [n] = await exec.query("select count(*)::int as n from client_alerts where store_connection_id is not null");
    expect(n!.n).toBe(4);
  });

  it("continues the next day without a second email; disconnecting the store deletes its alerts", async () => {
    const next = addDays(DAY, 1);
    const reauth = (await exec.query("select id from store_connections where external_store_id = 'st-ST5'"))[0]!.id;
    const created = await detectStoreAlerts(exec, { day: next });
    const again = created.find((a) => a.store_connection_id === reauth)!;
    expect(again).toMatchObject({ kind: "store_sync_failing", details: { since: DAY } });
    const [row] = await exec.query("select notified_at from client_alerts where id = $1", [again.id]);
    expect(row!.notified_at).not.toBeNull();

    await exec.query("delete from store_connections where id = $1", [reauth]);
    expect(await exec.query("select id from client_alerts where store_connection_id = $1", [reauth])).toEqual([]);
  });

  it("an alert is about an ad account or a store, never both, with a matching kind", async () => {
    const acct = (await exec.query("select id, client_id from ad_accounts where external_id = 'al-spike'"))[0]!;
    const store = (await exec.query("select id, client_id from store_connections where external_store_id = 'st-ST4'"))[0]!;
    const bad = [
      [acct.client_id, acct.id, null, "orders_stopped"],
      [store.client_id, null, store.id, "spend_spike"],
      [store.client_id, null, null, "store_sync_failing"],
    ];
    for (const [clientId, a, st, kind] of bad) {
      await expect(exec.query(
        "insert into client_alerts (workspace_id, client_id, ad_account_id, store_connection_id, kind, date) values ($1, $2, $3, $4, $5, '2026-01-05')",
        [ws, clientId, a, st, kind])).rejects.toThrow(/client_alerts_kind_check/);
    }
    // A store of another client can't be named (the foreign key includes the client).
    await expect(exec.query(
      "insert into client_alerts (workspace_id, client_id, store_connection_id, kind, date) values ($1, $2, $3, 'orders_stopped', '2026-01-05')",
      [ws, client, store.id])).rejects.toThrow(/client_alerts_store_fkey/);
  });
});

describe("below break-even (ADR-065)", () => {
  const day = (spend: number, value: number) => ({ spend: SAR(spend), value: SAR(value) });

  it("ROAS below 100 / margin on each of the 3 days and in total, with at least 300 spent, exactly", () => {
    expect(marginBasisPoints("40.00")).toBe(4000);
    expect(marginBasisPoints("33.33")).toBe(3333);
    expect(marginBasisPoints("100")).toBe(10000);
    expect(marginBasisPoints("0.00")).toBeNull();
    expect(marginBasisPoints("100.01")).toBeNull();
    expect(marginBasisPoints(null)).toBeNull();
    // 40% margin: break-even ROAS 2.5.
    expect(breakEvenRule([day(100, 200), day(100, 240), day(100, 249)], 4000, "SAR", "40.00")).toEqual([{ kind: "below_break_even", details: {
      currency: "SAR", spend_minor: "30000", value_minor: "68900", gross_margin_pct: "40.00", days: 3 } }]);
    expect(breakEvenRule([day(100, 200), day(100, 250), day(100, 200)], 4000, "SAR", "40.00")).toEqual([]); // exactly break-even one day
    expect(breakEvenRule([day(100, 0), day(100, 0), day(99, 0)], 4000, "SAR", "40.00")).toEqual([]); // 299 spent: too little to judge
    expect(breakEvenRule([day(150, 0), day(150, 0), day(0, 0)], 4000, "SAR", "40.00")).toEqual([]); // didn't run one day
    expect(breakEvenRule([day(100, 200), { spend: SAR(100), value: null }, day(100, 200)], 4000, "SAR", "40.00")).toEqual([]); // unknown value
  });

  it("is checked with the other ad-account alerts, from the client's chosen purchase value sources", async () => {
    const [c] = await exec.query("insert into clients (workspace_id, name) values ($1, 'Test Client BE1') returning id", [ws]);
    await db.as(superuser, (q) => q("insert into client_economics (workspace_id, client_id, gross_margin_pct, value_sources) values ($1, $2, 40, '{website,app}')", [ws, c!.id]));
    const mk = async (ext: string, perDay: Array<[number, number, number]>) => {
      const [a] = await exec.query(
        `insert into ad_accounts (workspace_id, client_id, platform, external_id, name, currency, status)
         values ($1, $2, 'tiktok', $3, $3, 'SAR', 'active') returning id`, [ws, c!.id, ext]);
      const [r] = await exec.query(
        `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status, started_at, finished_at)
         values ($1, $2, $3, 'tiktok', 'scheduled', $4, $5, 'succeeded', now(), now()) returning id`, [ws, c!.id, a!.id, addDays(DAY, -30), DAY]);
      const [raw] = await exec.query(
        `insert into raw_platform_payloads (workspace_id, client_id, ad_account_id, platform, endpoint, request_params, payload, payload_sha256, first_sync_run_id)
         values ($1, $2, $3::uuid, 'tiktok', '/test/', '{}', '{"test": true}', md5($3::uuid::text) || md5($3::uuid::text), $4) returning id`, [ws, c!.id, a!.id, r!.id]);
      for (let i = 0; i < 8; i++) {
        const [spend, web, app] = perDay[Math.max(0, i - 5)]!; // days 1-5 like the first given day, then the 3 given days
        await exec.query(
          `insert into metric_daily (workspace_id, client_id, ad_account_id, platform, level, entity_id, date, currency, spend_minor,
                                     purchase_value_minor, app_purchase_value_minor, raw_payload_id, sync_run_id)
           values ($1, $2, $3, 'tiktok', 'campaign', 'test-campaign', $4, 'SAR', $5, $6, $7, $8, $9)`,
          [ws, c!.id, a!.id, addDays(DAY, i - 7), String(SAR(spend)), String(SAR(web)), String(SAR(app)), raw!.id, r!.id]);
      }
      return a!.id as string;
    };
    // Website value alone is below 2.5x; with in-app value (the client counts both) one is above.
    const losing = await mk("be-losing", [[200, 300, 100], [200, 300, 100], [200, 300, 100]]); // ROAS 2.0
    const fine = await mk("be-fine", [[200, 300, 300], [200, 300, 300], [200, 300, 300]]); // ROAS 3.0 (1.5 website only)

    const created = await detectAlerts(exec, { day: DAY });
    const hits = created.filter((a) => a.kind === "below_break_even");
    expect(hits.map((a) => a.ad_account_id)).toEqual([losing]);
    expect(hits[0]!.details).toMatchObject({ spend_minor: "60000", value_minor: "120000", gross_margin_pct: "40.00", days: 3 });
    expect(created.some((a) => a.ad_account_id === fine)).toBe(false);
  });
});

describe("overall ROAS below break-even (ADR-066)", () => {
  /** A store client with a 40% margin (break-even 2.5), store net sales SAR 1,000 a day, and this much ad spend a day. */
  const storeWithSpend = async (name: string, spendPerDay: Array<number | null>, currency = "SAR") => {
    const store = await storeFor(name, Array(8).fill(10) as number[]);
    const [st] = await exec.query("select client_id from store_connections where id = $1", [store]);
    const clientId = st!.client_id as string;
    await db.as(superuser, (q) => q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, 40)", [ws, clientId]));
    const [a] = await exec.query(
      `insert into ad_accounts (workspace_id, client_id, platform, external_id, name, currency, status)
       values ($1, $2, 'snapchat', $3, $3, $4, 'active') returning id`, [ws, clientId, `sbe-${name}`, currency]);
    const [r] = await exec.query(
      `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status, started_at, finished_at)
       values ($1, $2, $3, 'snapchat', 'scheduled', $4, $5, 'succeeded', now(), now()) returning id`, [ws, clientId, a!.id, addDays(DAY, -30), DAY]);
    const [raw] = await exec.query(
      `insert into raw_platform_payloads (workspace_id, client_id, ad_account_id, platform, endpoint, request_params, payload, payload_sha256, first_sync_run_id)
       values ($1, $2, $3::uuid, 'snapchat', '/test/', '{}', '{"test": true}', md5($3::uuid::text) || md5($3::uuid::text), $4) returning id`, [ws, clientId, a!.id, r!.id]);
    for (let i = 0; i < spendPerDay.length; i++) {
      const v = spendPerDay[i];
      await exec.query(
        `insert into metric_daily (workspace_id, client_id, ad_account_id, platform, level, entity_id, date, currency, spend_minor, raw_payload_id, sync_run_id)
         values ($1, $2, $3, 'snapchat', 'campaign', 'test-campaign', $4, $5, $6, $7, $8)`,
        [ws, clientId, a!.id, addDays(DAY, i - (spendPerDay.length - 1)), currency, v == null ? null : String(SAR(v)), raw!.id, r!.id]);
    }
    return store;
  };

  it("store net sales / all channels' spend below break-even on each of the 3 days and in total", async () => {
    const losing = await storeWithSpend("BE1", [500, 450, 500]); // ROAS 2.0, 2.2, 2.0
    await storeWithSpend("BE2", [500, 300, 500]); // the middle day is above (3.33)
    await storeWithSpend("BE3", [500, null, 500]); // a day's spend unknown
    await storeWithSpend("BE4", [500, 500, 500], "USD"); // ads in another currency: never compared

    const created = await detectStoreAlerts(exec, { day: DAY });
    const hits = created.filter((a) => a.kind === "store_below_break_even");
    expect(hits.map((a) => a.store_connection_id)).toEqual([losing]);
    expect(hits[0]!.details).toMatchObject({ currency: "SAR", spend_minor: "145000", value_minor: "300000", gross_margin_pct: "40.00", days: 3 });
  });
});

describe("per-client alert settings (ADR-067)", () => {
  it("rules take the client's thresholds", () => {
    const week = Array(7).fill(SAR(100)) as bigint[];
    expect(spendRules(week, SAR(250), "SAR", { spikeFactorPct: 300, spikeMinMajor: 100 })).toEqual([]); // 2.5x < 3x
    expect(spendRules(week, SAR(300), "SAR", { spikeFactorPct: 300, spikeMinMajor: 100 }).map((a) => a.kind)).toEqual(["spend_spike"]);
    expect(spendRules(week, SAR(300), "SAR", { spikeFactorPct: 200, spikeMinMajor: 500 })).toEqual([]); // under the minimum
    expect(spendRules(week, SAR(150), "SAR", { spikeFactorPct: 150, spikeMinMajor: 100 }).map((a) => a.kind)).toEqual(["spend_spike"]);
    expect(orderRules(Array(7).fill(2) as number[], { orders: 0, cancelled: 0 }, 14).map((a) => a.kind)).toEqual(["orders_stopped"]);
    expect(orderRules(Array(7).fill(2) as number[], { orders: 0, cancelled: 0 })).toEqual([]); // default 35
    const loss = { spend: SAR(100), value: SAR(100) };
    expect(breakEvenRule(Array(5).fill(loss), 4000, "SAR", "40.00", 300)[0]!.details.days).toBe(5);
    expect(breakEvenRule([loss, loss], 4000, "SAR", "40.00", 300)).toEqual([]); // 200 < 300
    expect(breakEvenRule([loss, loss], 4000, "SAR", "40.00", 150).map((a) => a.kind)).toEqual(["below_break_even"]);
    expect(DEFAULT_ALERT_SETTINGS).toMatchObject({ spikeFactorPct: 200, spikeMinMajor: 100, breakEvenDays: 3, breakEvenMinSpendMajor: 300, ordersMinPrior: 35 });
  });

  it("a kind switched off for a client isn't recorded; other clients are unaffected", async () => {
    const day = addDays(DAY, 5); // a fresh day: nothing recorded yet
    const [c] = await exec.query("insert into clients (workspace_id, name) values ($1, 'Test Client AS1') returning id", [ws]);
    const [st] = await exec.query(
      `insert into store_connections (workspace_id, client_id, platform, external_store_id, name, currency, status, last_error_code, last_synced_at)
       values ($1, $2, 'zid', 'st-AS1', 'Test Store AS1', 'SAR', 'needs_reauth', 'ZID_UNAUTHORIZED', now()) returning id`, [ws, c!.id]);
    const before = await detectStoreAlerts(exec, { day });
    expect(before.some((a) => a.store_connection_id === st!.id && a.kind === "store_sync_failing")).toBe(true);
    await db.as(superuser, (q) => q("insert into client_alert_settings (workspace_id, client_id, disabled_kinds) values ($1, $2, '{store_sync_failing}')", [ws, c!.id]));
    const after = await detectStoreAlerts(exec, { day: addDays(day, 1) });
    expect(after.some((a) => a.store_connection_id === st!.id)).toBe(false);
    expect(after.some((a) => a.kind === "store_sync_failing")).toBe(true); // ST5-like stores of other clients still alert
  });
});

describe("orders dropped (ADR-068)", () => {
  it("some orders, but at most a quarter of the daily average, after at least 70 with orders every day", () => {
    const week = Array(7).fill(20) as number[]; // 140, average 20
    expect(orderRules(week, { orders: 5, cancelled: 2 })).toEqual([{ kind: "orders_dropped", details: {
      prior_orders: 140, prior_days: 7, orders: 5, cancelled_orders: 2 } }]); // exactly 25%
    expect(orderRules(week, { orders: 6, cancelled: 0 })).toEqual([]); // 30%
    expect(orderRules(week, { orders: 0, cancelled: 0 }).map((a) => a.kind)).toEqual(["orders_stopped"]);
    expect(orderRules(Array(7).fill(9) as number[], { orders: 1, cancelled: 0 })).toEqual([]); // 63 < 70: too few to judge
    expect(orderRules([20, 20, 20, 0, 20, 20, 40], { orders: 1, cancelled: 0 })).toEqual([]); // a day without orders before
  });
});
