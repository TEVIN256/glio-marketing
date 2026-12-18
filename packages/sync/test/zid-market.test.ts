import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, service, user } from "@glio/db/test-harness";
import { type ZidAppEvent, parseZidEvent } from "@glio/connectors";
import {
  InMemorySecretStore, type SqlExecutor, claimZidInstallForClient, claimZidInstallNewWorkspace, connectStore,
  createPendingZidInstall, findPendingZidInstall, hashInstallKey, newSecretRef, pendingInstallAllowsSignUp,
  purgeExpiredZidInstalls, reconnectZidStore, recordZidEvent, refreshStoreTokensIfDue, reservePendingZidInstall,
  workspacePlan, workspacesWithEndedPlan, zidPlanAccess,
} from "../src/index.ts";

let db: TestDb;
let exec: SqlExecutor;
const secrets = new InMemorySecretStore();
let merchant: string; // signs up from the install
let agencyOwner: string; // an existing GLIO customer
let stranger: string;
let agencyWs: string;
let agencyClient: string;

const tokens = (n: number) => ({ authorization: `auth-${n}`, managerToken: `mgr-${n}`, refreshToken: `refresh-${n}`, expiresIn: 1000 });
const store = (id: string, name = "Test Store Zid") => ({ externalId: id, name, timezone: "Asia/Riyadh", currency: "SAR" });
const ev = (name: string, storeId: string, over: Record<string, unknown> = {}): ZidAppEvent => {
  const p = parseZidEvent({ event_name: name, store_id: Number(storeId), store_uuid: "d78468cd-4b44-4fee-a00d-76561f35787c",
    plan_name: "Test Plan", plan_type: "Paid", status: "active", end_date: "2099-01-01T00:00:00.000000Z",
    merchant_email: "merchant@example.test", merchant_phone_no: "966500000000", ...over });
  if (p.kind !== "event") throw new Error(`not an event: ${JSON.stringify(p)}`);
  return p.event;
};

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (text, params) => db.as(service, (q) => q(text, params)), transaction: (fn) => db.as(service, fn) };
  merchant = await db.createUser("merchant-zid@example.test");
  agencyOwner = await db.createUser("agency-zid@example.test");
  stranger = await db.createUser("stranger-zid@example.test");
  agencyWs = (await db.as(user(agencyOwner), async (q) => (await q("select public.create_workspace('Test Agency Zid', 'agency') as id"))[0]!)).id;
  agencyClient = (await db.as(user(agencyOwner), async (q) =>
    (await q("insert into clients (workspace_id, name) values ($1, 'Test Client Z9') returning id", [agencyWs]))[0]!)).id;
});
afterAll(async () => {
  await db?.destroy();
});

describe("Zid App Market events", () => {
  it("parses the documented payload, keeps no email or phone, and ignores what GLIO doesn't use", () => {
    const e = ev("app.market.subscription.active", "507530");
    expect(e).toEqual({
      name: "app.market.subscription.active", appId: null, storeId: "507530", storeUuid: "d78468cd-4b44-4fee-a00d-76561f35787c",
      planName: "Test Plan", planType: "Paid", status: "active", endDate: "2099-01-01T00:00:00.000Z",
    });
    expect(JSON.stringify(e)).not.toMatch(/example\.test|9665/);
    expect(parseZidEvent({ event_name: "app.market.addon.purchased", store_id: 1 })).toEqual({ kind: "ignored", name: "app.market.addon.purchased" });
    expect(parseZidEvent({ event_name: "order.create", store_id: 1 }).kind).toBe("invalid");
    expect(parseZidEvent({ event_name: "app.market.application.install" }).kind).toBe("invalid");
    expect(parseZidEvent({ event_name: "app.market.application.install", store_id: "1; drop" }).kind).toBe("invalid");
    expect(parseZidEvent([]).kind).toBe("invalid");
  });

  it("plan access: active, ended by event, ended a day after the end date, unknown before any event", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const row = { installed: true, last_event: "app.market.subscription.active", plan_type: "Paid", end_date: "2027-01-01T00:00:00Z" };
    expect(zidPlanAccess(row, now)).toBe("active");
    expect(zidPlanAccess({ ...row, last_event: "app.market.subscription.warning" }, now)).toBe("active");
    for (const e of ["suspended", "expired", "refunded"]) expect(zidPlanAccess({ ...row, last_event: `app.market.subscription.${e}` }, now)).toBe("ended");
    expect(zidPlanAccess({ ...row, installed: false }, now)).toBe("ended");
    expect(zidPlanAccess({ ...row, end_date: "2026-12-16T13:00:00Z" }, now)).toBe("active"); // within the day Zid allows
    expect(zidPlanAccess({ ...row, end_date: "2026-12-15T00:00:00Z" }, now)).toBe("ended");
    expect(zidPlanAccess({ ...row, end_date: null }, now)).toBe("active");
    expect(zidPlanAccess(null, now)).toBe("unknown");
  });
});

describe("installing from the Zid App Market", () => {
  let key: string;

  it("keeps a new store as a pending install; only the key's hash is stored", async () => {
    ({ key } = await createPendingZidInstall({ db: exec, secrets }, { store: store("9001"), tokens: tokens(1) }));
    const [row] = await exec.query("select token_hash, secret_ref, store_name from zid_pending_installs where store_id = '9001'");
    expect(row!.token_hash).toBe(hashInstallKey(key));
    expect(JSON.stringify(row)).not.toContain(key);
    expect(JSON.parse(await secrets.get(row!.secret_ref))).toEqual({ authorization: "auth-1", managerToken: "mgr-1", refreshToken: "refresh-1" });
    expect(await pendingInstallAllowsSignUp(exec, key)).toBe(true);
    expect(await pendingInstallAllowsSignUp(exec, "made-up")).toBe(false);
    expect(await findPendingZidInstall(exec, { key: "made-up" })).toBeNull();
    expect(await findPendingZidInstall(exec, { key })).toMatchObject({ storeId: "9001", storeName: "Test Store Zid", storeHasWorkspace: false });
    // The home page looks up by account only (no cookie): an unreserved install isn't anyone's yet.
    expect(await findPendingZidInstall(exec, { key: null, userId: merchant })).toBeNull();
  });

  it("the new account is reserved the install: found on another device, not by anyone else, and no second sign-up", async () => {
    expect(await reservePendingZidInstall(exec, key, merchant)).toBe(true);
    expect(await reservePendingZidInstall(exec, key, stranger)).toBe(false);
    expect(await pendingInstallAllowsSignUp(exec, key)).toBe(false);
    expect(await findPendingZidInstall(exec, { userId: merchant })).toMatchObject({ storeId: "9001" });
    expect(await findPendingZidInstall(exec, { key: null, userId: merchant })).toMatchObject({ storeId: "9001" });
    expect(await findPendingZidInstall(exec, { key, userId: stranger })).toBeNull();
    expect(await findPendingZidInstall(exec, { userId: stranger })).toBeNull();
  });

  it("claiming creates the merchant's own workspace, paid through Zid, with the store connected (App Market keys)", async () => {
    const p = (await findPendingZidInstall(exec, { key, userId: merchant }))!;
    await expect(claimZidInstallNewWorkspace({ db: exec, secrets }, { installId: p.id, userId: stranger }))
      .rejects.toMatchObject({ code: "ZID_INSTALL_GONE" });
    const { workspaceId, clientId } = await claimZidInstallNewWorkspace({ db: exec, secrets }, { installId: p.id, userId: merchant });
    const [ws] = await exec.query("select kind, name from workspaces where id = $1", [workspaceId]);
    expect(ws).toEqual({ kind: "business", name: "Test Store Zid" });
    expect(await exec.query("select role from memberships where workspace_id = $1", [workspaceId])).toEqual([{ role: "owner" }]);
    const [c] = await exec.query(
      `select s.client_id, s.external_store_id, s.status, c.zid_app from store_connections s join store_credentials c on c.connection_id = s.id
       where s.workspace_id = $1`, [workspaceId]);
    expect(c).toEqual({ client_id: clientId, external_store_id: "9001", status: "active", zid_app: "market" });
    expect(await exec.query("select source, zid_store_id from workspace_billing where workspace_id = $1", [workspaceId]))
      .toEqual([{ source: "zid", zid_store_id: "9001" }]);
    // The merchant sees their workspace under RLS.
    expect((await db.as(user(merchant), (q) => q("select id from workspaces"))).map((r) => r.id)).toEqual([workspaceId]);
    // Used once.
    expect(await findPendingZidInstall(exec, { key, userId: merchant })).toBeNull();
    await expect(claimZidInstallNewWorkspace({ db: exec, secrets }, { installId: p.id, userId: merchant }))
      .rejects.toMatchObject({ code: "ZID_INSTALL_GONE" });
    expect(await workspacePlan(exec, workspaceId)).toMatchObject({ billed: true, access: "unknown" });
    expect(await workspacePlan(exec, agencyWs)).toMatchObject({ billed: false, access: "active" });
  });

  it("one paid workspace per store: a second install of the same store can't create another", async () => {
    const { key: k2 } = await createPendingZidInstall({ db: exec, secrets }, { store: store("9001"), tokens: tokens(2) });
    const p = (await findPendingZidInstall(exec, { key: k2 }))!;
    expect(p.storeHasWorkspace).toBe(true);
    await expect(claimZidInstallNewWorkspace({ db: exec, secrets }, { installId: p.id, userId: stranger }))
      .rejects.toMatchObject({ code: "ZID_STORE_HAS_WORKSPACE" });
  });

  it("an existing customer can attach the store to a client they manage, never to someone else's", async () => {
    const { key: k3 } = await createPendingZidInstall({ db: exec, secrets }, { store: store("9002", "Test Store Agency"), tokens: tokens(3) });
    const p = (await findPendingZidInstall(exec, { key: k3 }))!;
    await expect(claimZidInstallForClient({ db: exec, secrets }, { installId: p.id, userId: stranger, workspaceId: agencyWs, clientId: agencyClient }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await claimZidInstallForClient({ db: exec, secrets }, { installId: p.id, userId: agencyOwner, workspaceId: agencyWs, clientId: agencyClient });
    const [c] = await exec.query("select s.external_store_id, c.zid_app from store_connections s join store_credentials c on c.connection_id = s.id where s.client_id = $1", [agencyClient]);
    expect(c).toEqual({ external_store_id: "9002", zid_app: "market" });
    expect(await exec.query("select 1 from workspace_billing where workspace_id = $1", [agencyWs])).toEqual([]);
  });

  it("a refresh uses the App Market app's keys for its tokens", async () => {
    const [c] = await exec.query("select id from store_connections where client_id = $1", [agencyClient]);
    const apps: string[] = [];
    await refreshStoreTokensIfDue({ db: exec, secrets, refresh: async (_rt, app) => { apps.push(app); return tokens(4); } },
      { connectionId: c!.id, now: new Date(Date.now() + 31 * 86_400_000) });
    expect(apps).toEqual(["market"]);
  });
});

describe("App Market events change the store and the plan", () => {
  let paidWs: string;
  let privateRef: string;

  beforeAll(async () => {
    [{ workspace_id: paidWs }] = (await exec.query("select workspace_id from workspace_billing where zid_store_id = '9001'")) as [{ workspace_id: string }];
    // The same store also connected through the private app in the agency workspace (like WAKE UP today).
    const other = (await db.as(user(agencyOwner), async (q) =>
      (await q("insert into clients (workspace_id, name) values ($1, 'Test Client Z10') returning id", [agencyWs]))[0]!)).id;
    privateRef = newSecretRef("zid");
    await connectStore({ db: exec, secrets }, { workspaceId: agencyWs, clientId: other, userId: agencyOwner, platform: "zid", zidApp: "private",
      store: store("9001"), tokens: tokens(5), secretRef: privateRef });
  });

  it("records the plan; twice is the same as once; rated keeps the access event", async () => {
    await recordZidEvent({ db: exec, secrets }, ev("app.market.subscription.active", "9001"));
    await recordZidEvent({ db: exec, secrets }, ev("app.market.subscription.active", "9001"));
    await recordZidEvent({ db: exec, secrets }, ev("app.market.application.rated", "9001", { plan_name: null }));
    const [m] = await exec.query("select installed, plan_name, plan_type, last_event from zid_market_stores where store_id = '9001'");
    expect(m).toEqual({ installed: true, plan_name: "Test Plan", plan_type: "Paid", last_event: "app.market.subscription.active" });
    expect(JSON.stringify(await exec.query("select * from zid_market_stores"))).not.toMatch(/example\.test|9665/);
    expect(await workspacePlan(exec, paidWs)).toMatchObject({ billed: true, access: "active", planName: "Test Plan" });
    expect((await exec.query("select count(*)::int as n from audit_log where workspace_id = $1 and action = 'billing.zid_event'", [paidWs]))[0]!.n).toBe(3);
  });

  it("an expired plan pauses only the workspace paid through Zid; renewing brings it back", async () => {
    await recordZidEvent({ db: exec, secrets }, ev("app.market.subscription.expired", "9001", { status: "expire", end_date: null }));
    expect(await workspacesWithEndedPlan(exec)).toEqual(new Set([paidWs]));
    expect((await workspacePlan(exec, paidWs)).access).toBe("ended");
    await recordZidEvent({ db: exec, secrets }, ev("app.market.subscription.renew", "9001"));
    expect(await workspacesWithEndedPlan(exec)).toEqual(new Set());
  });

  it("uninstall drops the App Market tokens (history stays), keeps the private app's, and pauses the paid workspace", async () => {
    const before = await exec.query(
      "select s.id, c.secret_ref from store_connections s join store_credentials c on c.connection_id = s.id where s.workspace_id = $1", [paidWs]);
    const r = await recordZidEvent({ db: exec, secrets }, ev("app.market.application.uninstall", "9001", { status: "active" }));
    expect(r.droppedConnections).toBe(1);
    expect(secrets.has(before[0]!.secret_ref)).toBe(false);
    expect(await exec.query("select status, last_error_code from store_connections where id = $1", [before[0]!.id]))
      .toEqual([{ status: "needs_reauth", last_error_code: "ZID_UNINSTALLED" }]);
    expect(await exec.query("select 1 from store_credentials where connection_id = $1", [before[0]!.id])).toEqual([]);
    expect(secrets.has(privateRef)).toBe(true);
    expect(await workspacesWithEndedPlan(exec)).toEqual(new Set([paidWs]));
    // The unclaimed second install of the store is gone, with its tokens.
    expect(await exec.query("select 1 from zid_pending_installs where store_id = '9001' and claimed_at is null")).toEqual([]);
    expect((await exec.query("select count(*)::int as n from audit_log where action = 'store.uninstalled'"))[0]!.n).toBe(1);
  });

  it("reinstalling stores the new tokens on every connection of the store, with the App Market keys", async () => {
    const n = await reconnectZidStore({ db: exec, secrets }, { store: store("9001"), tokens: tokens(6) });
    expect(n).toBe(2);
    const rows = await exec.query(
      `select s.status, s.last_error_code, c.zid_app, c.secret_ref from store_connections s join store_credentials c on c.connection_id = s.id
       where s.external_store_id = '9001' order by s.workspace_id = $1`, [paidWs]);
    expect(rows.map((r) => [r.status, r.last_error_code, r.zid_app])).toEqual([["active", null, "market"], ["active", null, "market"]]);
    for (const row of rows) expect(JSON.parse(await secrets.get(row.secret_ref))).toMatchObject({ managerToken: "mgr-6" });
    expect(secrets.has(privateRef)).toBe(false); // replaced, not left behind
    await recordZidEvent({ db: exec, secrets }, ev("app.market.application.install", "9001"));
    expect(await workspacesWithEndedPlan(exec)).toEqual(new Set());
    expect(await reconnectZidStore({ db: exec, secrets }, { store: store("424242"), tokens: tokens(7) })).toBe(0);
  });

  it("installs never finished within 7 days are removed with their tokens", async () => {
    const { key } = await createPendingZidInstall({ db: exec, secrets }, { store: store("9003"), tokens: tokens(8) });
    const [p] = await exec.query("update zid_pending_installs set expires_at = now() - interval '1 minute' where token_hash = $1 returning secret_ref", [hashInstallKey(key)]);
    expect(await findPendingZidInstall(exec, { key })).toBeNull();
    expect(await purgeExpiredZidInstalls({ db: exec, secrets })).toBe(1);
    expect(secrets.has(p!.secret_ref)).toBe(false);
  });
});
