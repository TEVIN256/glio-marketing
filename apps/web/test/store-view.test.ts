import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, service } from "@glio/db/test-harness";
import type { SqlExecutor } from "@glio/sync";
import { addDays, todayIn } from "@glio/core";
import { loadStoreView } from "@/lib/store";

/**
 * The client page's store card (ADR-055): overall ROAS divides store net sales by ALL channels' ad spend on the days
 * that have store figures, like the report; the tracking check stays TikTok-only. SYNTHETIC data.
 */

let db: TestDb;
let exec: SqlExecutor;
let ws: string;
let client: string;
let conn: string;
const accounts: Record<string, string> = {};

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (t, p) => db.as(service, (q) => q(t, p)), transaction: (fn) => db.as(service, fn) };
  const owner = await db.createUser("store-view@example.test");
  ws = (await db.as({ kind: "user", id: owner }, async (q) => (await q("select public.create_workspace('Test Agency SV', 'agency') as id"))[0]!)).id;
  [{ id: client }] = await exec.query("insert into clients (workspace_id, name) values ($1, 'Test Client SV') returning id", [ws]) as [{ id: string }];
  for (const p of ["tiktok", "snapchat"]) {
    const [a] = await exec.query(
      "insert into ad_accounts (workspace_id, client_id, platform, external_id, currency, status) values ($1, $2, $3, $4, 'SAR', 'active') returning id",
      [ws, client, p, `test-${p}-sv`]);
    accounts[p] = a!.id;
  }
  [{ id: conn }] = await exec.query(
    "insert into store_connections (workspace_id, client_id, platform, external_store_id, currency) values ($1, $2, 'zid', 'test-store-sv', 'SAR') returning id",
    [ws, client]) as [{ id: string }];
  const [pay] = await exec.query(
    `insert into store_payloads (workspace_id, client_id, connection_id, platform, endpoint, request_params, payload, payload_sha256)
     values ($1, $2, $3, 'zid', '/orders', '{}', '{}', $4) returning id`, [ws, client, conn, "b".repeat(64)]);
  // Store days 1 and 2 only.
  for (const [date, orders, gross] of [["2026-11-01", 20, 400_000], ["2026-11-02", 30, 600_000]] as const) {
    await exec.query(
      `insert into store_sales_daily (workspace_id, client_id, connection_id, platform, date, currency, orders, gross_sales_minor,
         cancelled_orders, refunded_orders, refunded_minor, partially_refunded_orders, net_sales_minor, raw_payload_id)
       values ($1, $2, $3, 'zid', $4, 'SAR', $5, $6, 0, 0, 0, 0, $6, $7)`, [ws, client, conn, date, orders, gross, pay!.id]);
  }
});
afterAll(async () => {
  await db?.destroy();
});

async function spend(platform: string, date: string, minor: number | null, value: number | null = null, currency = "SAR") {
  const acc = accounts[platform]!;
  const [run] = await exec.query(
    `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status)
     values ($1, $2, $3, $4, 'manual', $5, $5, 'succeeded') returning id`, [ws, client, acc, platform, date]);
  const [raw] = await exec.query(
    `insert into raw_platform_payloads (workspace_id, client_id, ad_account_id, platform, endpoint, request_params, payload, payload_sha256, first_sync_run_id)
     values ($1, $2, $3, $4, 'report', '{}', $5, $6, $7) returning id`,
    [ws, client, acc, platform, JSON.stringify({ date, minor }), randomBytes(32).toString("hex"), run!.id]);
  await exec.query(
    `insert into metric_daily (workspace_id, client_id, ad_account_id, platform, level, entity_id, date, currency, spend_minor, purchase_value_minor, raw_payload_id, sync_run_id)
     values ($1, $2, $3, $4, 'campaign', 'c1', $5, $6, $7, $8, $9, $10)
     on conflict (ad_account_id, level, entity_id, date) do update set spend_minor = excluded.spend_minor, currency = excluded.currency`,
    [ws, client, acc, platform, date, currency, minor, value, raw!.id, run!.id]);
}

describe("store card: overall ROAS over all channels", () => {
  it("divides net sales by TikTok + Snapchat spend on the store's days; the tracking check uses TikTok only", async () => {
    await spend("tiktok", "2026-11-01", 50_000, 300_000);
    await spend("tiktok", "2026-11-02", 70_000, 500_000);
    await spend("snapchat", "2026-11-02", 30_000);
    await spend("tiktok", "2026-11-03", 99_000, 1); // no store figures that day: left out of both
    const v = (await loadStoreView(exec, client, { from: "2026-11-01", to: "2026-11-03" }))!;
    expect(v.netMinor).toBe(1_000_000n);
    expect(v.adSpendMinor).toBe(150_000n); // 500 + 700 + 300
    expect(v.tiktokSpendMinor).toBe(120_000n);
    expect(v.tiktokWebValueMinor).toBe(800_000n);
    expect(v.tracking).toBe("consistent"); // TikTok credits 80% of store gross
  });

  it("gives no overall ROAS when a channel's spend is in another currency or unknown for a day", async () => {
    await spend("snapchat", "2026-11-02", 30_000, null, "USD");
    expect((await loadStoreView(exec, client, { from: "2026-11-01", to: "2026-11-02" }))!.adSpendMinor).toBeNull();
    await spend("snapchat", "2026-11-02", null);
    const v = (await loadStoreView(exec, client, { from: "2026-11-01", to: "2026-11-02" }))!;
    expect(v.adSpendMinor).toBeNull();
    expect(v.tiktokSpendMinor).toBe(120_000n); // the tracking check is unaffected
  });
});

describe("store card: today so far", () => {
  it("recomputes today's figures from the newest archived check of today, and ignores older days' checks", async () => {
    const order = (id: string, total: string, status = "new") => ({
      id, created_at: "x", status, payment_status: "paid", order_total: total, order_total_string: null,
      transaction_amount: null, transaction_amount_string: null, currency_code: "SAR", source: "Store",
    });
    const check = async (day: string, at: string, orders: unknown[], trigger?: string) => exec.query(
      `insert into store_payloads (workspace_id, client_id, connection_id, platform, endpoint, request_params, payload, payload_sha256)
       values ($1, $2, $3, 'zid', '/orders', '{}', $4, $5)`,
      [ws, client, conn, JSON.stringify({ kind: "today_so_far", partial: true, day, checked_at: at, orders, ...(trigger ? { trigger } : {}) }), randomBytes(32).toString("hex")]);
    const period = { from: "2026-11-01", to: "2026-11-02" };
    expect((await loadStoreView(exec, client, period))!.today).toBeNull();
    const today = todayIn("Asia/Riyadh");
    await check(addDays(today, -1), "2026-01-01T00:00:00.000Z", [order("1", "999.00")]);
    expect((await loadStoreView(exec, client, period))!.today).toBeNull(); // yesterday's check is not today
    await check(today, "2026-01-01T08:00:00.000Z", [order("1", "100.00")]);
    await check(today, "2026-01-01T09:00:00.000Z", [order("1", "100.00"), order("2", "15.00"), order("3", "50.00", "cancelled")]);
    const v = (await loadStoreView(exec, client, period))!;
    expect(v.today).toEqual({ day: today, checkedAt: "2026-01-01T09:00:00.000Z", currency: "SAR", orders: 2, netMinor: 11_500n, cancelledOrders: 1, zidEvent: null });
    await check(today, "2026-01-01T09:05:00.000Z", [order("1", "100.00")], "zid:order.status.update");
    expect((await loadStoreView(exec, client, period))!.today).toMatchObject({ orders: 1, zidEvent: "order.status.update" });
    expect(v.orders).toBe(50); // the period's figures are unchanged
  });
});

describe("store card: a Salla store", () => {
  it("reads the client's Salla store like a Zid one: net sales and overall ROAS over all channels", async () => {
    const [{ id: sc }] = await exec.query("insert into clients (workspace_id, name) values ($1, 'Test Client SV Salla') returning id", [ws]) as [{ id: string }];
    const [{ id: sconn }] = await exec.query(
      "insert into store_connections (workspace_id, client_id, platform, external_store_id, currency) values ($1, $2, 'salla', 'test-salla-sv', 'SAR') returning id",
      [ws, sc]) as [{ id: string }];
    const [pay] = await exec.query(
      `insert into store_payloads (workspace_id, client_id, connection_id, platform, endpoint, request_params, payload, payload_sha256)
       values ($1, $2, $3, 'salla', '/orders', '{}', '{}', $4) returning id`, [ws, sc, sconn, "c".repeat(64)]);
    await exec.query(
      `insert into store_sales_daily (workspace_id, client_id, connection_id, platform, date, currency, orders, gross_sales_minor,
         cancelled_orders, refunded_orders, refunded_minor, partially_refunded_orders, net_sales_minor, raw_payload_id)
       values ($1, $2, $3, 'salla', '2026-11-01', 'SAR', 10, 200000, 1, 1, 20000, 0, 180000, $4)`, [ws, sc, sconn, pay!.id]);
    const [acc] = await exec.query(
      "insert into ad_accounts (workspace_id, client_id, platform, external_id, currency, status) values ($1, $2, 'meta', 'test-meta-sv', 'SAR', 'active') returning id",
      [ws, sc]);
    const [run] = await exec.query(
      `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status)
       values ($1, $2, $3, 'meta', 'manual', '2026-11-01', '2026-11-01', 'succeeded') returning id`, [ws, sc, acc!.id]);
    const [raw] = await exec.query(
      `insert into raw_platform_payloads (workspace_id, client_id, ad_account_id, platform, endpoint, request_params, payload, payload_sha256, first_sync_run_id)
       values ($1, $2, $3, 'meta', 'report', '{}', '{}', $4, $5) returning id`, [ws, sc, acc!.id, randomBytes(32).toString("hex"), run!.id]);
    await exec.query(
      `insert into metric_daily (workspace_id, client_id, ad_account_id, platform, level, entity_id, date, currency, spend_minor, raw_payload_id, sync_run_id)
       values ($1, $2, $3, 'meta', 'campaign', 'c1', '2026-11-01', 'SAR', 60000, $4, $5)`, [ws, sc, acc!.id, raw!.id, run!.id]);
    const v = (await loadStoreView(exec, sc, { from: "2026-11-01", to: "2026-11-01" }))!;
    expect(v.connection).toMatchObject({ platform: "salla", externalStoreId: "test-salla-sv" });
    expect(v).toMatchObject({ orders: 10, netMinor: 180_000n, refundedMinor: 20_000n, adSpendMinor: 60_000n, cancelledOrders: 1 });
  });
});
