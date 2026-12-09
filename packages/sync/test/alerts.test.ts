import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, service, user } from "@glio/db/test-harness";
import { addDays } from "@glio/core";
import { type SqlExecutor, detectAlerts, spendRules } from "../src/index.ts";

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
});
