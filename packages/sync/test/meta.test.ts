import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, service, user } from "@glio/db/test-harness";
import { type FetchLike, MetaConnector, appSecretProof } from "@glio/connectors";
import {
  InMemorySecretStore, type SqlExecutor, connectAdAccounts, createPendingConnection, disconnectAdAccount, dropUnusedTokens, newSecretRef,
  reconcile, runSync, suggestForClient,
} from "../src/index.ts";

/** SYNTHETIC Meta Graph API (shapes from developers.facebook.com: ad-account/insights). Every call must carry the stored token and its proof. */
const ACCOUNT = "100000000000077";
const TOKEN = "test-meta-system-user-token";
const SECRET = "test-meta-app-secret";
const fetch: FetchLike = async (url, init) => {
  const u = new URL(url);
  if (init?.headers?.Authorization !== `Bearer ${TOKEN}` || u.searchParams.get("appsecret_proof") !== appSecretProof(TOKEN, SECRET)) {
    return { status: 400, json: async () => ({ error: { code: 190, message: "Invalid OAuth access token." } }) };
  }
  if (u.searchParams.get("level") === "account") {
    return { status: 200, json: async () => ({ data: [{
      spend: "150.01", impressions: "1500", clicks: "40", account_currency: "SAR",
      actions: [{ action_type: "omni_purchase", value: "3" }], action_values: [{ action_type: "omni_purchase", value: "399.995" }],
      date_start: "2026-01-01", date_stop: "2026-01-02",
    }] }) };
  }
  return { status: 200, json: async () => ({ data: [
    { campaign_id: "test-meta-camp", campaign_name: "Test Meta Campaign", spend: "100.01", impressions: "1000", clicks: "30", account_currency: "SAR",
      actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "300.005" }],
      date_start: "2026-01-01", date_stop: "2026-01-01" },
    { campaign_id: "test-meta-camp", campaign_name: "Test Meta Campaign", spend: "50", impressions: "500", clicks: "10", account_currency: "SAR",
      actions: [{ action_type: "omni_purchase", value: "1" }], action_values: [{ action_type: "omni_purchase", value: "99.99" }],
      date_start: "2026-01-02", date_stop: "2026-01-02" },
  ] }) };
};

let db: TestDb;
let exec: SqlExecutor;
let owner: string;
let wsId: string;
let clientId: string;
let accountId: string;
const vault = new InMemorySecretStore();
const ref = newSecretRef("meta");
const connector = new MetaConnector({ fetch, appSecret: SECRET });

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (text, params) => db.as(service, (q) => q(text, params)), transaction: (fn) => db.as(service, fn) };
  owner = await db.createUser("meta-owner@example.test");
  wsId = (await db.as(user(owner), async (q) => (await q("select public.create_workspace('Test Agency Meta', 'agency') as id"))[0]!)).id;
  clientId = (await db.as(user(owner), async (q) => (await q("insert into clients (workspace_id, name) values ($1, 'Test Client MT1') returning id", [wsId]))[0]!)).id;
});
afterAll(async () => {
  await db?.destroy();
});

describe("Meta end to end (synthetic)", () => {
  it("connects with the token in the secret store only", async () => {
    const r = await connectAdAccounts({ db: exec, secrets: vault }, {
      workspaceId: wsId, clientId, userId: owner, platform: "meta", accessToken: TOKEN, secretRef: ref, scopes: ["ads_read"],
      accounts: [{ externalId: ACCOUNT, name: "Test Meta Account", currency: "SAR", timezone: "Asia/Riyadh" }],
    });
    accountId = r.connected[0]!.adAccountId;
    expect(await vault.get(ref)).toBe(TOKEN);
    expect(JSON.stringify(await exec.query("select * from ad_accounts a join ad_account_credentials c on c.ad_account_id = a.id"))).not.toContain(TOKEN);
  });

  it("syncs per campaign per day (purchase value rounded to halalas), stores the raw pages, and reconciles", async () => {
    const sync = await runSync({ db: exec, connector, secrets: vault, retry: { sleep: async () => {}, baseDelayMs: 1 } },
      { adAccountId: accountId, kind: "manual", dateFrom: "2026-01-01", dateTo: "2026-01-02" });
    expect(sync.status).toBe("succeeded");
    const rows = await exec.query(
      `select date::text, platform, spend_minor::text as spend, clicks::text, conversions::text, purchase_value_minor::text as value
       from metric_daily where ad_account_id = $1 order by date`, [accountId]);
    expect(rows).toEqual([
      { date: "2026-01-01", platform: "meta", spend: "10001", clicks: "30", conversions: "2.0000", value: "30001" },
      { date: "2026-01-02", platform: "meta", spend: "5000", clicks: "10", conversions: "1.0000", value: "9999" },
    ]);
    const [raw] = await exec.query("select endpoint, payload::text as p from raw_platform_payloads where first_sync_run_id = $1 and request_params ->> 'level' = 'campaign' limit 1", [sync.syncRunId]);
    expect(raw!.endpoint).toBe("/act_{ad_account_id}/insights");
    expect(raw!.p).toContain("300.005"); // the exact value Meta sent stays in the raw payload
    expect(raw!.p).not.toContain(TOKEN);
    const rec = await reconcile({ db: exec, connector, secrets: vault, retry: { sleep: async () => {} }, log: () => {} }, { syncRunId: sync.syncRunId });
    expect(rec.status).toBe("ok");
  });

  it("GLIO's suggestions ignore Meta campaigns (read-only: no executor for Meta)", async () => {
    const out = await suggestForClient({ db: exec, secrets: vault }, { clientId, yesterday: "2026-01-02" });
    expect(out.created).toEqual([]);
    expect(out.skipped.map((s) => s.campaignId)).not.toContain("test-meta-camp");
  });

  it("the account picker accepts Meta (migration 0023)", async () => {
    const id = await createPendingConnection({ db: exec, secrets: vault }, {
      workspaceId: wsId, clientId, userId: owner, platform: "meta", accessToken: "test-meta-other-token",
      accounts: [{ externalId: "100000000000078", name: "Test Meta Account 2", currency: "SAR", timezone: "Asia/Riyadh" }, { externalId: ACCOUNT, name: null, currency: null, timezone: null }],
    });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("disconnecting never sends Meta's token to TikTok's revoke, and deletes it", async () => {
    const revoked: string[] = [];
    const r = await disconnectAdAccount({ db: exec, secrets: vault, revoke: async (t) => { revoked.push(t); } },
      { workspaceId: wsId, clientId, adAccountId: accountId, userId: owner });
    expect(r.disconnected).toBe(true);
    expect(revoked).toEqual([]);
    expect(vault.has(ref)).toBe(false);
    // The shared cleanup path skips Meta's tokens for TikTok's revoke as well.
    const other = newSecretRef("meta");
    await vault.put(other, "test-meta-orphan");
    const dropped = await dropUnusedTokens({ db: exec, secrets: vault, revoke: async (t) => { revoked.push(t); } }, [other]);
    expect(dropped).toMatchObject({ deleted: 1, revoked: 0 });
    expect(revoked).toEqual([]);
  });
});
