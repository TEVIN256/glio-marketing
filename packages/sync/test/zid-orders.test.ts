import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, service, user } from "@glio/db/test-harness";
import { type FetchLike, ZidConnector } from "@glio/connectors";
import {
  InMemorySecretStore, type SqlExecutor, ZID_ORDER_EVENTS, connectStore, newSecretRef, subscribeZidOrderEvents, verifyZidOrderDelivery,
  zidOrderEventConnections, zidOrderEventDay, zidOrderWebhookPassword,
} from "../src/index.ts";

const SECRET = "test-webhook-secret-0123456789abcdef";

describe("Zid order event signatures (ADR-081)", () => {
  const body = Buffer.from(JSON.stringify({ id: 1, created_at: "2026-01-10 12:00:00", customer: { name: "Test Customer" } }));
  const password = zidOrderWebhookPassword(SECRET, "42");
  const sig = createHmac("sha256", password).update(body).digest("hex");
  const auth = `Basic ${Buffer.from(`glio:${password}`).toString("base64")}`;

  it("derives a different password per store, and none without a real secret", () => {
    expect(password).toMatch(/^[0-9a-f]{64}$/);
    expect(zidOrderWebhookPassword(SECRET, "43")).not.toBe(password);
    expect(() => zidOrderWebhookPassword("short", "42")).toThrow(/not set/);
  });
  it("accepts only Zid's signature and credentials for that store, over the raw bytes", () => {
    const ok = { rawBody: body, signature: sig, authorization: auth, secret: SECRET, storeId: "42" };
    expect(verifyZidOrderDelivery(ok)).toBe(true);
    expect(verifyZidOrderDelivery({ ...ok, signature: sig.toUpperCase() })).toBe(true); // hex case doesn't matter
    expect(verifyZidOrderDelivery({ ...ok, storeId: "43" })).toBe(false); // signed for another store
    expect(verifyZidOrderDelivery({ ...ok, rawBody: Buffer.from(`${body.toString()} `) })).toBe(false); // body changed
    expect(verifyZidOrderDelivery({ ...ok, authorization: null })).toBe(false);
    expect(verifyZidOrderDelivery({ ...ok, signature: null })).toBe(false);
    expect(verifyZidOrderDelivery({ ...ok, authorization: "Basic Z2xpbzp3cm9uZw==" })).toBe(false);
    expect(verifyZidOrderDelivery({ ...ok, secret: "" })).toBe(false);
  });
  it("reads only the order's day", () => {
    expect(zidOrderEventDay({ created_at: "2026-01-10 12:00:00", customer: {} })).toBe("2026-01-10");
    expect(zidOrderEventDay({ created_at: 5 })).toBeNull();
    expect(zidOrderEventDay([])).toBeNull();
    expect(zidOrderEventDay(null)).toBeNull();
  });
});

describe("subscribing a store to order events", () => {
  let db: TestDb;
  let exec: SqlExecutor;
  const secrets = new InMemorySecretStore();
  const tokens = { authorization: "auth-1", managerToken: "mgr-1", refreshToken: "refresh-1", expiresIn: 94608000 };
  let market: string;
  let privateApp: string;
  beforeAll(async () => {
    db = await TestDb.create();
    exec = { query: (t, p) => db.as(service, (q) => q(t, p)), transaction: (fn) => db.as(service, fn) };
    const owner = await db.createUser("zid-orders@example.test");
    const ws = (await db.as(user(owner), async (q) => (await q("select public.create_workspace('Test Agency ZO', 'agency') as id"))[0]!)).id;
    const [a] = await exec.query("insert into clients (workspace_id, name) values ($1, 'Test Client ZO1') returning id", [ws]);
    const [b] = await exec.query("insert into clients (workspace_id, name) values ($1, 'Test Client ZO2') returning id", [ws]);
    market = (await connectStore({ db: exec, secrets }, { workspaceId: ws, clientId: a!.id, userId: owner, platform: "zid", zidApp: "market",
      store: { externalId: "9001", name: "Test Store M", timezone: "Asia/Riyadh", currency: "SAR" }, tokens, secretRef: newSecretRef("zid") })).connectionId;
    privateApp = (await connectStore({ db: exec, secrets }, { workspaceId: ws, clientId: b!.id, userId: owner, platform: "zid", zidApp: "private",
      store: { externalId: "9002", name: "Test Store P", timezone: "Asia/Riyadh", currency: "SAR" }, tokens, secretRef: newSecretRef("zid") })).connectionId;
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("creates one signed webhook per order event for an App Market store; leaves the private app alone", async () => {
    const bodies: Array<Record<string, string>> = [];
    const fetch: FetchLike = async (_url, init) => {
      bodies.push(JSON.parse(init!.body!));
      return { status: 200, json: async () => ({ status: "object", data: { id: "w" } }) };
    };
    const deps = { db: exec, secrets, connector: new ZidConnector({ fetch }) };
    expect(await subscribeZidOrderEvents(deps, { connectionId: market, targetBase: "https://www.example.test/", secret: SECRET })).toBe(4);
    expect(bodies.map((b) => b.event).sort()).toEqual([...ZID_ORDER_EVENTS].sort());
    for (const b of bodies) {
      expect(b).toMatchObject({ target_url: "https://www.example.test/api/zid/orders?store=9001", original_id: "glio-orders", username: "glio",
        password: zidOrderWebhookPassword(SECRET, "9001") });
    }
    bodies.length = 0;
    expect(await subscribeZidOrderEvents(deps, { connectionId: privateApp, targetBase: "https://www.example.test", secret: SECRET })).toBe(0);
    expect(bodies).toEqual([]);
  });

  it("an event is for the store's active App Market connections only", async () => {
    expect((await zidOrderEventConnections(exec, "9001")).length).toBe(1);
    expect(await zidOrderEventConnections(exec, "9002")).toEqual([]); // private app: no order events
    await exec.query("update store_connections set status = 'needs_reauth' where id = $1", [market]);
    expect(await zidOrderEventConnections(exec, "9001")).toEqual([]);
    await exec.query("update store_connections set status = 'active' where id = $1", [market]);
  });
});
