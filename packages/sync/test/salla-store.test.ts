import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TestDb, service, user } from "@glio/db/test-harness";
import { type FetchLike, PlatformError, SallaConnector, type SallaRedactedOrder, type SallaTokens } from "@glio/connectors";
import {
  InMemorySecretStore, type SqlExecutor, aggregateSallaDay, connectStore, deleteClientData, detectStoreAlerts, disconnectStore,
  newSecretRef, refreshSallaTokensIfDue, syncStoreSales,
} from "../src/index.ts";
import { sallaOrder, sallaPage } from "../../connectors/test/fixtures/salla-orders.ts";

const o = (id: string, over: Partial<SallaRedactedOrder> = {}): SallaRedactedOrder => ({
  id, reference_id: null, date: "2026-01-01 10:00:00.000000", timezone: "Asia/Riyadh", status: "completed", total: "100",
  currency: "SAR", exchange_base_currency: "SAR", exchange_currency: "SAR", exchange_rate: "1.00000000",
  refund_amount: "0", refund_currency: "SAR", pending_refund_amount: null, source: "store", ...over,
});

describe("Salla store day figures", () => {
  it("counts unpaid orders, leaves out cancelled and failed payments, deducts restored, flags returns under way", () => {
    const f = aggregateSallaDay([
      o("1"),
      o("2", { status: "payment_pending", total: "50.25" }), // not paid yet: still counted, as with Zid
      o("3", { status: "under_review", total: "20" }), // cash on delivery waiting for review
      o("4", { status: "canceled" }),
      o("5", { status: "payment_failed" }),
      o("6", { status: "restored", total: "30.00" }),
      o("7", { status: "restoring", total: "40" }),
      o("8", { status: "delivered", total: "10", refund_amount: "5" }),
    ], "SAR");
    expect(f).toEqual({
      currency: "SAR", orders: 6, grossMinor: 25025n, cancelledOrders: 2, refundedOrders: 1, refundedMinor: 3000n,
      partiallyRefundedOrders: 2, netMinor: 22025n,
    });
  });

  it("refuses rather than guesses: unknown status, missing total, another currency, a sub-halala amount", () => {
    expect(() => aggregateSallaDay([o("1", { status: "on_the_moon" })], "SAR")).toThrow(PlatformError);
    expect(() => aggregateSallaDay([o("1", { status: null })], "SAR")).toThrow(/status/);
    expect(() => aggregateSallaDay([o("1", { total: null })], "SAR")).toThrow(/no total/);
    expect(() => aggregateSallaDay([o("1", { currency: "KWD", total: "18.345" })], "SAR")).toThrow(/KWD/);
    try { aggregateSallaDay([o("1", { total: "1.005" })], "SAR"); } catch (e) { expect(e).toMatchObject({ code: "STORE_BAD_AMOUNT" }); }
    expect(() => aggregateSallaDay([o("1", { total: "1.005" })], "SAR")).toThrow(/isn.t a SAR amount/);
    expect(aggregateSallaDay([o("1", { status: "canceled", total: null, currency: null })], "SAR")).toMatchObject({ orders: 0, cancelledOrders: 1 });
    expect(aggregateSallaDay([], "SAR")).toMatchObject({ orders: 0, grossMinor: 0n });
    expect(aggregateSallaDay([], null)).toBeNull();
  });
});

let db: TestDb;
let exec: SqlExecutor;
let owner: string;
let wsId: string;
let clientId: string;
let zidClientId: string;
let otherClientId: string;
const secrets = new InMemorySecretStore();
let ordersByDay: Record<string, unknown[]>;
let calls: string[];
let status: number;
const fetch: FetchLike = async (url, init) => {
  calls.push(url);
  if (!JSON.stringify(init?.headers ?? {}).includes("Bearer salla-access-1")) {
    return { status: 401, json: async () => ({ status: 401, success: false, error: { code: "Unauthorized", message: "The access token is invalid" } }) };
  }
  if (status !== 200) return { status, json: async () => ({ status, success: false, error: { code: "error", message: "x" } }) };
  // Salla files each order under a day of its own (ordersByDay's keys); the request returns every day in [from_date, to_date].
  const from = new URL(url).searchParams.get("from_date") ?? "";
  const to = new URL(url).searchParams.get("to_date") ?? "";
  const list = Object.keys(ordersByDay).sort().filter((d) => d >= from && d <= to).flatMap((d) => ordersByDay[d]!);
  return { status: 200, json: async () => sallaPage(list, 1, 1, list.length) };
};
const deps = () => ({ db: exec, secrets, salla: new SallaConnector({ fetch }), retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1, sleep: async () => {} } });
const tokens: SallaTokens = { accessToken: "salla-access-1", refreshToken: "salla-refresh-1", expiresIn: 1209599 };
const store = { externalId: "salla-test-store-1", name: "Test Salla Store", timezone: null, currency: "SAR" };
const at = (day: string, time = "10:00:00") => ({ date: { date: `${day} ${time}.000000`, timezone_type: 3, timezone: "Asia/Riyadh" } });

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (text, params) => db.as(service, (q) => q(text, params)), transaction: (fn) => db.as(service, fn) };
  owner = await db.createUser("salla-owner@example.test");
  wsId = (await db.as(user(owner), async (q) => (await q("select public.create_workspace('Test Agency Salla', 'agency') as id"))[0]!)).id;
  await db.as(user(owner), async (q) => {
    clientId = (await q("insert into clients (workspace_id, name) values ($1, 'Test Client S1') returning id", [wsId]))[0]!.id;
    zidClientId = (await q("insert into clients (workspace_id, name) values ($1, 'Test Client S2') returning id", [wsId]))[0]!.id;
    otherClientId = (await q("insert into clients (workspace_id, name) values ($1, 'Test Client S3') returning id", [wsId]))[0]!.id;
  });
});
beforeEach(() => {
  calls = [];
  status = 200;
  ordersByDay = {
    "2026-01-01": [sallaOrder(1, at("2026-01-01")), sallaOrder(2, { ...at("2026-01-01", "23:59:59"), total: { amount: 250.5, currency: "SAR" } }),
      sallaOrder(3, { ...at("2026-01-01"), status: { slug: "canceled" } })],
    "2026-01-02": [sallaOrder(4, at("2026-01-02")), sallaOrder(5, { ...at("2026-01-02"), status: { slug: "restored" }, total: { amount: 40, currency: "SAR" } }),
      sallaOrder(6, at("2026-01-03", "00:10:00"))], // returned for the 2nd but placed on the 3rd: not this day
  };
});
afterAll(async () => {
  await db?.destroy();
});

describe("Salla store connection and sync", () => {
  let connectionId: string;

  it("connects a Salla store: tokens only in the secret store; one store per client, whatever the platform", async () => {
    const ref = newSecretRef("salla");
    expect(ref).toMatch(/^vault:glio\/salla\//);
    const r = await connectStore({ db: exec, secrets }, { workspaceId: wsId, clientId, userId: owner, platform: "salla", store, tokens, secretRef: ref });
    connectionId = r.connectionId;
    expect(JSON.parse(await secrets.get(ref))).toEqual({ accessToken: "salla-access-1", refreshToken: "salla-refresh-1" });
    const dump = JSON.stringify(await exec.query("select * from store_connections s join store_credentials c on c.connection_id = s.id"));
    expect(dump).not.toContain("salla-access-1");
    expect(dump).not.toContain("salla-refresh-1");
    const [c] = await exec.query("select platform, external_store_id, currency from store_connections where id = $1", [connectionId]);
    expect(c).toEqual({ platform: "salla", external_store_id: "salla-test-store-1", currency: "SAR" });
    // The same client can't also have a Zid store (checked in code and by the database).
    const zidStore = { externalId: "zid-1", name: "Z", timezone: "Asia/Riyadh", currency: "SAR" };
    const zidTokens = { authorization: "a", managerToken: "m", refreshToken: "r", expiresIn: null };
    await expect(connectStore({ db: exec, secrets }, {
      workspaceId: wsId, clientId, userId: owner, platform: "zid", zidApp: "private", store: zidStore, tokens: zidTokens, secretRef: newSecretRef("zid"),
    })).rejects.toMatchObject({ code: "STORE_ALREADY_CONNECTED" });
    await expect(exec.query(
      "insert into store_connections (workspace_id, client_id, platform, external_store_id) values ($1, $2, 'zid', 'zid-raw')", [wsId, clientId],
    )).rejects.toThrow(/store_connections_client_id_key/);
    await expect(exec.query(
      "insert into store_connections (workspace_id, client_id, platform, external_store_id) values ($1, $2, 'shopify', 'x')", [wsId, otherClientId],
    )).rejects.toThrow(/platform_check/);
    // Another client may have a Zid store as before.
    await connectStore({ db: exec, secrets }, {
      workspaceId: wsId, clientId: zidClientId, userId: owner, platform: "zid", zidApp: "private", store: zidStore, tokens: zidTokens, secretRef: newSecretRef("zid"),
    });
  });

  it("refuses to attach the same Salla store to a second client", async () => {
    await expect(connectStore({ db: exec, secrets }, {
      workspaceId: wsId, clientId: otherClientId, userId: owner, platform: "salla", store, tokens, secretRef: newSecretRef("salla"),
    })).rejects.toMatchObject({ code: "STORE_CONNECTED_ELSEWHERE" });
  });

  it("syncs each store day; stores no personal data; re-running changes nothing", async () => {
    expect(await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-01", dateTo: "2026-01-02" })).toEqual({ days: 2, orders: 4, complete: true, remaining: 0, todayOrders: null });
    expect(Object.fromEntries(new URL(calls[0]!).searchParams)).toEqual({ from_date: "2026-01-01", to_date: "2026-01-03", per_page: "30", page: "1" });
    const rows = await exec.query(
      `select date::text, platform, orders, gross_sales_minor::text as gross, cancelled_orders, refunded_orders, refunded_minor::text as refunded, net_sales_minor::text as net
       from store_sales_daily where connection_id = $1 order by date`, [connectionId]);
    expect(rows).toEqual([
      { date: "2026-01-01", platform: "salla", orders: 2, gross: "35050", cancelled_orders: 1, refunded_orders: 0, refunded: "0", net: "35050" },
      { date: "2026-01-02", platform: "salla", orders: 2, gross: "14000", cancelled_orders: 0, refunded_orders: 1, refunded: "4000", net: "10000" },
    ]);
    const [p] = await exec.query("select endpoint, request_params, payload from store_payloads where connection_id = $1 and payload->>'day' = '2026-01-02'", [connectionId]);
    expect(p).toMatchObject({ endpoint: "/orders", request_params: { from_date: "2026-01-01", to_date: "2026-01-03", per_page: "30" }, payload: { outside_day: 4 } });
    const payloads = JSON.stringify(await exec.query("select payload from store_payloads"));
    for (const personal of ["Test Customer", "customer@example.test", "500000000", "Test City", "Test Product", "TESTTXN0001"]) expect(payloads).not.toContain(personal);

    const before = JSON.stringify(await exec.query("select * from store_sales_daily where connection_id = $1 order by date", [connectionId]));
    const n = (await exec.query("select count(*)::int as n from store_payloads"))[0]!.n;
    await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-01", dateTo: "2026-01-02" });
    expect(JSON.stringify(await exec.query("select * from store_sales_daily where connection_id = $1 order by date", [connectionId]))).toBe(before);
    expect((await exec.query("select count(*)::int as n from store_payloads"))[0]!.n).toBe(n);
  });

  it("counts an order just after midnight even when Salla files it under the previous (UTC) day", async () => {
    // 01:30 on Jan 7 in Riyadh is 22:30 UTC on Jan 6: a UTC filter returns it only for the 6th.
    ordersByDay["2026-01-06"] = [sallaOrder(60, at("2026-01-07", "01:30:00"))];
    await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-06", dateTo: "2026-01-07" });
    const rows = await exec.query("select date::text, orders from store_sales_daily where connection_id = $1 and date in ('2026-01-06', '2026-01-07') order by date", [connectionId]);
    expect(rows).toEqual([{ date: "2026-01-06", orders: 0 }, { date: "2026-01-07", orders: 1 }]);
  });

  it("an order it doesn't understand stops that day, not the others; nothing is written for it and the code is recorded", async () => {
    ordersByDay["2026-01-10"] = [sallaOrder(40, { ...at("2026-01-10"), status: { slug: "teleported" } })];
    ordersByDay["2026-01-12"] = [sallaOrder(41, at("2026-01-12"))];
    // The 10th is refused, the 11th and 12th (around it) are still synced, now and on every later sync.
    for (let run = 0; run < 2; run++) {
      expect(await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-10", dateTo: "2026-01-12" })).toMatchObject({ days: 3, complete: true });
      const rows = await exec.query("select date::text, orders from store_sales_daily where connection_id = $1 and date between '2026-01-10' and '2026-01-12' order by date", [connectionId]);
      expect(rows).toEqual([{ date: "2026-01-11", orders: 0 }, { date: "2026-01-12", orders: 1 }]);
      const [c] = await exec.query("select status, last_error_code from store_connections where id = $1", [connectionId]);
      expect(c).toEqual({ status: "active", last_error_code: "SALLA_UNKNOWN_STATUS" });
    }
    const alerts = await detectStoreAlerts(exec, { day: "2026-01-12" });
    expect(alerts.find((a) => a.store_connection_id === connectionId)).toMatchObject({ kind: "store_sync_failing", details: { error_code: "SALLA_UNKNOWN_STATUS" } });
    delete ordersByDay["2026-01-10"];
    await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-10", dateTo: "2026-01-10" });
    expect((await exec.query("select last_error_code from store_connections where id = $1", [connectionId]))[0]!.last_error_code).toBeNull();
  });

  it("a refused sign-in right after the tokens were replaced (a refresh ran meanwhile) doesn't mark the store for reconnecting", async () => {
    const ref = (await exec.query("select secret_ref from store_credentials where connection_id = $1", [connectionId]))[0]!.secret_ref;
    const rotating: FetchLike = async () => {
      // Another run refreshed while this sync was under way: new tokens stored, Salla retired the old access token.
      await secrets.put(ref, JSON.stringify({ accessToken: "salla-access-2", refreshToken: "salla-refresh-2" }));
      return { status: 401, json: async () => ({ status: 401, success: false, error: { code: "Unauthorized", message: "The access token is invalid" } }) };
    };
    const d = { ...deps(), salla: new SallaConnector({ fetch: rotating }) };
    await expect(syncStoreSales(d, { connectionId, dateFrom: "2026-01-13", dateTo: "2026-01-13" })).rejects.toMatchObject({ code: "SALLA_UNAUTHORIZED" });
    expect((await exec.query("select status, last_error_code from store_connections where id = $1", [connectionId]))[0])
      .toEqual({ status: "active", last_error_code: "SALLA_UNAUTHORIZED" });
    await secrets.put(ref, JSON.stringify({ accessToken: "salla-access-1", refreshToken: "salla-refresh-1" }));
  });

  it("a refused sign-in marks the store as needing to reconnect; the store alert sees it", async () => {
    await secrets.put((await exec.query("select secret_ref from store_credentials where connection_id = $1", [connectionId]))[0]!.secret_ref,
      JSON.stringify({ accessToken: "revoked", refreshToken: "salla-refresh-1" }));
    await expect(syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-05", dateTo: "2026-01-05" })).rejects.toMatchObject({ code: "SALLA_UNAUTHORIZED" });
    const [c] = await exec.query("select status, last_error_code from store_connections where id = $1", [connectionId]);
    expect(c).toEqual({ status: "needs_reauth", last_error_code: "SALLA_UNAUTHORIZED" });
    const alerts = await detectStoreAlerts(exec, { day: "2026-01-05" });
    expect(alerts.find((a) => a.store_connection_id === connectionId)).toMatchObject({ kind: "store_sync_failing", details: { error_code: "SALLA_UNAUTHORIZED", needs_reauth: true } });
    await secrets.put((await exec.query("select secret_ref from store_credentials where connection_id = $1", [connectionId]))[0]!.secret_ref,
      JSON.stringify({ accessToken: "salla-access-1", refreshToken: "salla-refresh-1" }));
    await syncStoreSales(deps(), { connectionId, dateFrom: "2026-01-05", dateTo: "2026-01-05" });
    expect((await exec.query("select status from store_connections where id = $1", [connectionId]))[0]!.status).toBe("active");
  });
});

describe("Salla token refresh (single-use refresh tokens)", () => {
  let connectionId: string;
  let ref: string;
  beforeAll(async () => {
    ref = newSecretRef("salla");
    connectionId = (await connectStore({ db: exec, secrets }, {
      workspaceId: wsId, clientId: otherClientId, userId: owner, platform: "salla",
      store: { ...store, externalId: "salla-test-store-2" }, tokens, secretRef: ref,
    })).connectionId;
  });

  it("refreshes only when due (weekly, or under 5 days left), and stores the new set at once", async () => {
    const used: string[] = [];
    const refresh = async (rt: string) => {
      used.push(rt);
      return { accessToken: `access-after-${rt}`, refreshToken: `${rt}-next`, expiresIn: 1209599 };
    };
    expect(await refreshSallaTokensIfDue({ db: exec, secrets, refresh }, { connectionId })).toBe("not_due");
    expect(await refreshSallaTokensIfDue({ db: exec, secrets, refresh }, { connectionId, now: new Date(Date.now() + 10 * 86_400_000) })).toBe("refreshed");
    expect(used).toEqual(["salla-refresh-1"]);
    expect(JSON.parse(await secrets.get(ref))).toEqual({ accessToken: "access-after-salla-refresh-1", refreshToken: "salla-refresh-1-next" });
    const [cred] = await exec.query("select refreshed_at, expires_at from store_credentials where connection_id = $1", [connectionId]);
    expect(new Date(cred!.expires_at).getTime() - new Date(cred!.refreshed_at).getTime()).toBe(1209599_000);
    // 10 days after that refresh the access token has 4 days left: due even though under the weekly mark... and over it.
    await exec.query("update store_credentials set refreshed_at = now(), expires_at = now() + interval '4 days' where connection_id = $1", [connectionId]);
    expect(await refreshSallaTokensIfDue({ db: exec, secrets, refresh }, { connectionId })).toBe("refreshed");
    expect(used).toEqual(["salla-refresh-1", "salla-refresh-1-next"]);
  });

  it("two refreshes at the same time use the refresh token once", async () => {
    await exec.query("update store_credentials set refreshed_at = now() - interval '8 days' where connection_id = $1", [connectionId]);
    const used: string[] = [];
    const refresh = async (rt: string) => {
      used.push(rt);
      await new Promise((r) => setTimeout(r, 50));
      return { accessToken: "a-concurrent", refreshToken: `${rt}-c`, expiresIn: 1209599 };
    };
    const results = await Promise.all([
      refreshSallaTokensIfDue({ db: exec, secrets, refresh }, { connectionId }),
      refreshSallaTokensIfDue({ db: exec, secrets, refresh }, { connectionId }),
    ]);
    expect(results.sort()).toEqual(["not_due", "refreshed"]);
    expect(used).toHaveLength(1);
  });

  it("a refused refresh (reused token, uninstalled app) marks the store as needing to reconnect", async () => {
    await exec.query("update store_credentials set refreshed_at = now() - interval '8 days' where connection_id = $1", [connectionId]);
    const refused = async () => { throw new PlatformError("refused", "salla", "SALLA_TOKEN_FAILED", false); };
    await expect(refreshSallaTokensIfDue({ db: exec, secrets, refresh: refused }, { connectionId })).rejects.toMatchObject({ code: "SALLA_TOKEN_FAILED" });
    expect((await exec.query("select status, last_error_code from store_connections where id = $1", [connectionId]))[0])
      .toEqual({ status: "needs_reauth", last_error_code: "SALLA_TOKEN_FAILED" });
  });

  it("Salla busy or down at refresh time: the store stays active and the next run tries again", async () => {
    await exec.query("update store_connections set status = 'active', last_error_code = null where id = $1", [connectionId]);
    await exec.query("update store_credentials set refreshed_at = now() - interval '8 days' where connection_id = $1", [connectionId]);
    const down = async () => { throw new PlatformError("down", "salla", "SALLA_TOKEN_UNAVAILABLE", false); };
    await expect(refreshSallaTokensIfDue({ db: exec, secrets, refresh: down }, { connectionId })).rejects.toMatchObject({ code: "SALLA_TOKEN_UNAVAILABLE" });
    expect((await exec.query("select status, last_error_code from store_connections where id = $1", [connectionId]))[0])
      .toEqual({ status: "active", last_error_code: "SALLA_TOKEN_UNAVAILABLE" });
    const refresh = async (rt: string) => ({ accessToken: "a-later", refreshToken: `${rt}-later`, expiresIn: 1209599 });
    expect(await refreshSallaTokensIfDue({ db: exec, secrets, refresh }, { connectionId })).toBe("refreshed");
  });

  it("disconnecting removes the Salla tokens; deleting a client never sends them to an ad platform's revoke", async () => {
    expect(await disconnectStore({ db: exec, secrets }, { workspaceId: wsId, clientId: otherClientId, connectionId, userId: owner })).toBe(true);
    expect(secrets.has(ref)).toBe(false);
    const ref2 = newSecretRef("salla");
    await connectStore({ db: exec, secrets }, { workspaceId: wsId, clientId: otherClientId, userId: owner, platform: "salla", store: { ...store, externalId: "salla-test-store-3" }, tokens, secretRef: ref2 });
    const revoked: string[] = [];
    await deleteClientData({ db: exec, secrets, revoke: async (t) => { revoked.push(t); } }, { workspaceId: wsId, clientId: otherClientId, deletedBy: owner });
    expect(secrets.has(ref2)).toBe(false);
    expect(revoked).toEqual([]);
  });
});
