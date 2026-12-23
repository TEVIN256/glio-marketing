import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TestDb, service, user } from "@glio/db/test-harness";
import { type FetchLike, type RedactedOrder, ZidConnector } from "@glio/connectors";
import {
  InMemorySecretStore, type SqlExecutor, aggregateStoreDay, connectStore, deleteClientData, disconnectStore,
  newSecretRef, refreshStoreTokensIfDue, syncStoreSales,
} from "../src/index.ts";
import { zidOrder } from "../../connectors/test/fixtures/zid-orders.ts";

const o = (id: string, over: Partial<RedactedOrder> = {}): RedactedOrder => ({
  id, created_at: "2026-01-01 10:00:00", status: "new", payment_status: "paid", order_total: "100.00", order_total_string: null, transaction_amount: null, transaction_amount_string: null, currency_code: "SAR", source: "Store", ...over,
});

describe("store day figures", () => {
  it("counts sales, leaves out cancelled and voided, deducts full refunds, flags partial ones", () => {
    const f = aggregateStoreDay([
      o("1"),
      o("2", { order_total: "50.25", payment_status: "pending" }), // cash on delivery: still a sale
      o("3", { status: "canceled" }),
      o("4", { payment_status: "voided" }),
      o("5", { payment_status: "refunded", order_total: "20.00" }),
      o("6", { status: "reversed", order_total: "10.00" }),
      o("7", { status: "partially_reversed", order_total: "30.00" }),
    ], "SAR");
    expect(f).toEqual({
      currency: "SAR", orders: 5, grossMinor: 21025n, cancelledOrders: 2, refundedOrders: 2, refundedMinor: 3000n,
      partiallyRefundedOrders: 1, netMinor: 18025n,
    });
  });

  it("refuses to guess: mixed currency or a missing total is an error; an empty day is zero", () => {
    expect(() => aggregateStoreDay([o("1"), o("2", { currency_code: "USD" })], "SAR")).toThrow(/USD/);
    // WAKE UP's real order 502481391: shown as 18.345 KWD, the store charged 220.80 SAR.
    const kwd = o("2", { currency_code: "KWD", order_total: "18.345", order_total_string: "18.345 KWD", transaction_amount: "220.8", transaction_amount_string: "220.80 SAR" });
    expect(aggregateStoreDay([o("1"), kwd], "SAR")).toMatchObject({ orders: 2, grossMinor: 32080n });
    expect(aggregateStoreDay([{ ...kwd, transaction_amount_string: "220.80 ر.س" }], "SAR")).toMatchObject({ grossMinor: 22080n });
    expect(() => aggregateStoreDay([{ ...kwd, transaction_amount_string: "18.345 KWD" }], "SAR")).toThrow(/KWD/); // charged in KWD: not counted as SAR
    expect(() => aggregateStoreDay([o("1", { order_total: null })], "SAR")).toThrow(/no total/);
    expect(() => aggregateStoreDay([o("1", { order_total: "1.005" })], "SAR")).toThrow(/isn.t a SAR amount/);
    expect(aggregateStoreDay([], "SAR")).toMatchObject({ orders: 0, grossMinor: 0n, netMinor: 0n });
    expect(aggregateStoreDay([], null)).toBeNull();
  });
});

let db: TestDb;
let exec: SqlExecutor;
let owner: string;
let wsId: string;
let clientId: string;
let otherClientId: string;
const secrets = new InMemorySecretStore();
let ordersByDay: Record<string, unknown[]>;
let calls: string[];
let status: number;
const fetch: FetchLike = async (url, init) => {
  calls.push(url);
  if (JSON.stringify(init?.headers ?? {}).includes("Bearer auth-1") === false) return { status: 401, json: async () => ({}) };
  if (status !== 200) return { status, json: async () => ({}) };
  const day = (new URL(url).searchParams.get("date_from") ?? "").slice(0, 10);
  const list = ordersByDay[day] ?? [];
  return { status: 200, json: async () => ({ status: "object", orders: list, total_order_count: list.length }) };
};
const deps = () => ({ db: exec, secrets, connector: new ZidConnector({ fetch }), retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1, sleep: async () => {} } });
const tokens = { authorization: "auth-1", managerToken: "mgr-1", refreshToken: "refresh-1", expiresIn: 94608000 };
const store = { externalId: "test-store-1", name: "Test Store", timezone: "Asia/Riyadh", currency: "SAR" };

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (text, params) => db.as(service, (q) => q(text, params)), transaction: (fn) => db.as(service, fn) };
  owner = await db.createUser("store-owner@example.test");
  wsId = (await db.as(user(owner), async (q) => (await q("select public.create_workspace('Test Agency Store', 'agency') as id"))[0]!)).id;
  await db.as(user(owner), async (q) => {
    clientId = (await q("insert into clients (workspace_id, name) values ($1, 'Test Client Z1') returning id", [wsId]))[0]!.id;
    otherClientId = (await q("insert into clients (workspace_id, name) values ($1, 'Test Client Z2') returning id", [wsId]))[0]!.id;
  });
});
beforeEach(() => {
  calls = [];
  status = 200;
  ordersByDay = {
    "2026-01-01": [zidOrder(1), zidOrder(2, { order_total: "250.50" }), zidOrder(3, { order_status: { name: "x", code: "canceled" } })],
    "2026-01-02": [zidOrder(4, { payment_status: "refunded", order_total: "40.00" }), zidOrder(5)],
  };
});
afterAll(async () => {
  await db?.destroy();
});

describe("Zid store connection and sync", () => {
  let connectionId: string;

  it("connects: tokens only in the secret store, the table keeps a reference; audited", async () => {
    const ref = newSecretRef("zid");
    const r = await connectStore({ db: exec, secrets }, { workspaceId: wsId, clientId, userId: owner, platform: "zid", zidApp: "private", store, tokens, secretRef: ref });
    connectionId = r.connectionId;
    expect(r.reconnected).toBe(false);
    expect(secrets.has(ref)).toBe(true);
    const dump = JSON.stringify(await exec.query("select * from store_connections s join store_credentials c on c.connection_id = s.id"));
    expect(dump).not.toContain("auth-1");
    expect(dump).not.toContain("refresh-1");
    const [a] = await exec.query("select action, metadata from audit_log where action = 'store.connected'");
    expect(a!.metadata).toMatchObject({ external_store_id: "test-store-1", client_id: clientId });
  });

  it("refuses to attach the same store to a second client", async () => {
    await expect(connectStore({ db: exec, secrets }, {
      workspaceId: wsId, clientId: otherClientId, userId: owner, platform: "zid", zidApp: "private", store, tokens, secretRef: newSecretRef("zid"),
    })).rejects.toMatchObject({ code: "STORE_CONNECTED_ELSEWHERE" });
  });

  it("syncs each day with Riyadh boundaries; stores no personal data; re-running changes nothing", async () => {
    expect(await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-01", dateTo: "2026-01-02" })).toEqual({ days: 2, orders: 4, complete: true, remaining: 0, todayOrders: null });
    expect(new URL(calls[0]!).searchParams.get("date_from")).toBe("2026-01-02T00:00:00.000+0300"); // newest first
    expect(new URL(calls[1]!).searchParams.get("date_from")).toBe("2026-01-01T00:00:00.000+0300");
    const rows = await exec.query(
      `select date::text, orders, gross_sales_minor::text as gross, cancelled_orders, refunded_minor::text as refunded, net_sales_minor::text as net
       from store_sales_daily where connection_id = $1 order by date`, [connectionId]);
    expect(rows).toEqual([
      { date: "2026-01-01", orders: 2, gross: "35050", cancelled_orders: 1, refunded: "0", net: "35050" },
      { date: "2026-01-02", orders: 2, gross: "14000", cancelled_orders: 0, refunded: "4000", net: "10000" },
    ]);
    const payloads = JSON.stringify(await exec.query("select payload from store_payloads"));
    for (const personal of ["Test Customer", "customer@example.test", "966500000000", "Test Street"]) expect(payloads).not.toContain(personal);

    const before = JSON.stringify(await exec.query("select * from store_sales_daily order by date"));
    const nPayloads = (await exec.query("select count(*)::int as n from store_payloads"))[0]!.n;
    await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-01", dateTo: "2026-01-02" });
    expect(JSON.stringify(await exec.query("select * from store_sales_daily order by date"))).toBe(before);
    expect((await exec.query("select count(*)::int as n from store_payloads"))[0]!.n).toBe(nPayloads);
  });

  it("within a time budget: missing days first, newest first, then continues where it stopped", async () => {
    ordersByDay["2026-01-05"] = [zidOrder(50)];
    ordersByDay["2026-01-06"] = [zidOrder(60)];
    calls = [];
    let t = 0;
    const now = () => t++; // each check advances the clock by 1
    // Budget allows exactly one day: the newest MISSING day (01-06), not an already-synced one.
    const first = await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-01", dateTo: "2026-01-06", deadlineAt: 1, now });
    expect(first).toMatchObject({ days: 1, complete: false, remaining: 5 });
    expect(new URL(calls[0]!).searchParams.get("date_from")).toBe("2026-01-06T00:00:00.000+0300");
    const second = await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-01", dateTo: "2026-01-06" });
    expect(second.complete).toBe(true);
    expect(new URL(calls[1]!).searchParams.get("date_from")).toBe("2026-01-05T00:00:00.000+0300"); // still-missing day before synced ones
    const dates = (await exec.query("select date::text as d from store_sales_daily where connection_id = $1 order by date", [connectionId])).map((r) => r.d);
    expect(dates).toEqual(["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05", "2026-01-06"]);
  });

  it("a later cancellation updates the day on the next sync", async () => {
    ordersByDay["2026-01-01"] = [zidOrder(1), zidOrder(2, { order_total: "250.50", order_status: { name: "x", code: "cancelled" } })];
    await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-01", dateTo: "2026-01-01" });
    const [r] = await exec.query("select orders, net_sales_minor::text as net from store_sales_daily where connection_id = $1 and date = '2026-01-01'", [connectionId]);
    expect(r).toEqual({ orders: 1, net: "10000" });
  });

  it("today so far: fetched first, archived as a provisional check, never written as a finished day", async () => {
    const at = Date.parse("2026-01-10T09:00:00Z"); // 12:00 in Riyadh
    ordersByDay["2026-01-10"] = [zidOrder(70)];
    calls = [];
    const r = await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-09", dateTo: "2026-01-09", today: true, now: () => at });
    expect(r).toMatchObject({ days: 1, todayOrders: 1, complete: true });
    expect(new URL(calls[0]!).searchParams.get("date_from")).toBe("2026-01-10T00:00:00.000+0300"); // today first
    expect(await exec.query("select 1 from store_sales_daily where connection_id = $1 and date = '2026-01-10'", [connectionId])).toEqual([]);
    const checks = async () => (await exec.query(
      `select payload->>'day' as day, payload->>'partial' as partial, payload->>'checked_at' as checked, jsonb_array_length(payload->'orders') as n
       from store_payloads where connection_id = $1 and payload->>'kind' = 'today_so_far' order by id`, [connectionId]));
    expect(await checks()).toEqual([{ day: "2026-01-10", partial: "true", checked: "2026-01-10T09:00:00.000Z", n: 1 }]);
    // A later check is a new row, so the newest one is the latest state; without `today` nothing is fetched for today.
    ordersByDay["2026-01-10"] = [zidOrder(70), zidOrder(71)];
    await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-09", dateTo: "2026-01-09", today: true, now: () => at + 60_000 });
    expect((await checks()).map((c) => c.n)).toEqual([1, 2]);
    calls = [];
    expect(await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-09", dateTo: "2026-01-09", now: () => at })).toMatchObject({ todayOrders: null });
    expect(calls).toHaveLength(1);
    // A Zid order event about today: today only, and the check says what started it.
    calls = [];
    expect(await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-10", dateTo: "2026-01-10", today: true, todayOnly: true,
      trigger: "zid:order.create", now: () => at + 120_000 })).toMatchObject({ days: 0, todayOrders: 2 });
    expect(calls).toHaveLength(1);
    const [last] = await exec.query("select payload->>'trigger' as t from store_payloads where connection_id = $1 order by id desc limit 1", [connectionId]);
    expect(last!.t).toBe("zid:order.create");
    delete ordersByDay["2026-01-10"];
  });

  it("a refused sign-in marks the store as needing to reconnect, and writes nothing", async () => {
    status = 401;
    await expect(syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-08", dateTo: "2026-01-08" })).rejects.toMatchObject({ code: "ZID_UNAUTHORIZED" });
    const [c] = await exec.query("select status, last_error_code from store_connections where id = $1", [connectionId]);
    expect(c).toEqual({ status: "needs_reauth", last_error_code: "ZID_UNAUTHORIZED" });
    expect((await exec.query("select count(*)::int as n from store_sales_daily where date = '2026-01-08'"))[0]!.n).toBe(0);
    status = 200;
    await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-08", dateTo: "2026-01-08" });
    expect((await exec.query("select status from store_connections where id = $1", [connectionId]))[0]!.status).toBe("active");
  });

  it("refreshes tokens only when due, and replaces the whole set", async () => {
    const refresh = async (rt: string, app: string) => {
      expect(rt).toBe("refresh-1");
      expect(app).toBe("private");
      return { authorization: "auth-1", managerToken: "mgr-2", refreshToken: "refresh-2", expiresIn: 1000 };
    };
    expect(await refreshStoreTokensIfDue({ db: exec, secrets, refresh }, { connectionId })).toBe("not_due");
    const later = new Date(Date.now() + 31 * 86_400_000);
    expect(await refreshStoreTokensIfDue({ db: exec, secrets, refresh }, { connectionId, now: later })).toBe("refreshed");
    const [{ secret_ref }] = (await exec.query("select secret_ref from store_credentials where connection_id = $1", [connectionId])) as [{ secret_ref: string }];
    expect(JSON.parse(await secrets.get(secret_ref))).toEqual({ authorization: "auth-1", managerToken: "mgr-2", refreshToken: "refresh-2" });
  });

  it("disconnecting removes the store's sales and its tokens; audited", async () => {
    const [{ secret_ref }] = (await exec.query("select secret_ref from store_credentials where connection_id = $1", [connectionId])) as [{ secret_ref: string }];
    expect(await disconnectStore({ db: exec, secrets }, { workspaceId: wsId, clientId, connectionId, userId: owner })).toBe(true);
    expect(secrets.has(secret_ref)).toBe(false);
    expect((await exec.query("select count(*)::int as n from store_sales_daily where connection_id = $1", [connectionId]))[0]!.n).toBe(0);
    expect((await exec.query("select count(*)::int as n from audit_log where action = 'store.disconnected'"))[0]!.n).toBe(1);
  });

  it("deleting a client also deletes its store tokens, and never sends them to the ad platform's revoke", async () => {
    const ref = newSecretRef("zid");
    await connectStore({ db: exec, secrets }, { workspaceId: wsId, clientId: otherClientId, userId: owner, platform: "zid", zidApp: "private", store, tokens, secretRef: ref });
    const revoked: string[] = [];
    await deleteClientData({ db: exec, secrets, revoke: async (t) => { revoked.push(t); } }, { workspaceId: wsId, clientId: otherClientId, deletedBy: owner });
    expect(secrets.has(ref)).toBe(false);
    expect(revoked).toEqual([]);
  });
});

import { storeAmountToMinor } from "../src/index.ts";
describe("store order totals", () => {
  it("reads float noise as Zid's displayed amount, but refuses a real sub-halala amount", () => {
    expect(storeAmountToMinor("124.15", "SAR", "1")).toBe(12415n);
    expect(storeAmountToMinor("124.1499994817", "SAR", "1")).toBe(12415n);
    expect(storeAmountToMinor("99.9900000001", "SAR", "1")).toBe(9999n);
    expect(() => storeAmountToMinor("10.005", "SAR", "7")).toThrow(/isn't a SAR amount/);
    // WAKE UP's real order: residue of ~0.01 halala; Zid displays 110.00 SAR.
    expect(storeAmountToMinor("110.00009950243000", "SAR", "502709396", "110.00 SAR")).toBe(11000n);
    expect(storeAmountToMinor("1234.5000001", "SAR", "1", "1,234.50 SAR")).toBe(123450n);
    expect(() => storeAmountToMinor("110.00009950243000", "SAR", "1")).toThrow(/isn't a SAR amount/); // no display: not guessed
    expect(() => storeAmountToMinor("110.0000995", "SAR", "1", "120.00 SAR")).toThrow(/isn't a SAR amount/); // display disagrees
  });
});
