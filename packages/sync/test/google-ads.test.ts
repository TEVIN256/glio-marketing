import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, service, user } from "@glio/db/test-harness";
import { type FetchLike, GoogleAdsConnector } from "@glio/connectors";
import {
  GoogleAdsAccessTokenStore, InMemorySecretStore, type SqlExecutor, connectAdAccounts, createPendingConnection, disconnectAdAccount,
  newSecretRef, reconcile, runSync, suggestForClient,
} from "../src/index.ts";

/** SYNTHETIC Google Ads API (shapes from developers.google.com). Calls must use the minted access token, never the refresh token. */
const ACCOUNT = "3330000001~9990000001";
let refreshCalls = 0;
const fetch: FetchLike = async (url, init) => {
  const u = new URL(url);
  if (u.hostname === "oauth2.googleapis.com") {
    refreshCalls++;
    expect(new URLSearchParams(init?.body).get("refresh_token")).toBe("google-refresh-1");
    return { status: 200, json: async () => ({ access_token: "google-access-1", expires_in: 3599 }) };
  }
  if (init?.headers?.Authorization !== "Bearer google-access-1") return { status: 401, json: async () => ({ error: { code: 401, status: "UNAUTHENTICATED" } }) };
  expect(init?.headers?.["login-customer-id"]).toBe("9990000001");
  const q = String(JSON.parse(init?.body ?? "{}").query);
  if (q.startsWith("SELECT customer.currency_code")) return { status: 200, json: async () => ({ results: [{ customer: { currencyCode: "SAR" } }] }) };
  if (q.includes("FROM customer WHERE")) {
    return { status: 200, json: async () => ({ results: [{ metrics: { costMicros: "150004000", impressions: "1500", clicks: "40", conversions: 3.5, conversionsValue: 399.995 } }], requestId: "t" }) };
  }
  return { status: 200, json: async () => ({ requestId: `r-${Math.random()}`, results: [
    { campaign: { id: "701", name: "Test Google Campaign" }, segments: { date: "2026-01-01" },
      metrics: { costMicros: "100002000", impressions: "1000", clicks: "30", conversions: 2.5, conversionsValue: 300.005 } },
    { campaign: { id: "701", name: "Test Google Campaign" }, segments: { date: "2026-01-02" },
      metrics: { costMicros: "50002000", impressions: "500", clicks: "10", conversions: 1, conversionsValue: 99.99 } },
  ] }) };
};

let db: TestDb;
let exec: SqlExecutor;
let owner: string;
let wsId: string;
let clientId: string;
let accountId: string;
const vault = new InMemorySecretStore();
const ref = newSecretRef("google_ads");
const connector = new GoogleAdsConnector({ fetch });
const tokens = () => new GoogleAdsAccessTokenStore(vault, (rt) => connector.refresh({ clientId: "test-client", clientSecret: "test-secret", refreshToken: rt }));

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (text, params) => db.as(service, (q) => q(text, params)), transaction: (fn) => db.as(service, fn) };
  owner = await db.createUser("google-owner@example.test");
  wsId = (await db.as(user(owner), async (q) => (await q("select public.create_workspace('Test Agency Google', 'agency') as id"))[0]!)).id;
  clientId = (await db.as(user(owner), async (q) => (await q("insert into clients (workspace_id, name) values ($1, 'Test Client GA1') returning id", [wsId]))[0]!)).id;
});
afterAll(async () => {
  await db?.destroy();
});

describe("Google Ads end to end (synthetic)", () => {
  it("connects with the REFRESH token in the secret store only", async () => {
    const r = await connectAdAccounts({ db: exec, secrets: vault }, {
      workspaceId: wsId, clientId, userId: owner, platform: "google_ads", accessToken: "google-refresh-1", secretRef: ref,
      accounts: [{ externalId: ACCOUNT, name: "Test Google Account", currency: "SAR", timezone: "Asia/Riyadh" }],
    });
    accountId = r.connected[0]!.adAccountId;
    expect(await vault.get(ref)).toBe("google-refresh-1");
    expect(JSON.stringify(await exec.query("select * from ad_accounts a join ad_account_credentials c on c.ad_account_id = a.id"))).not.toContain("google-refresh");
  });

  it("syncs with a minted access token through the manager, rounds to halalas, keeps fractional conversions, and reconciles", async () => {
    const secrets = tokens();
    const sync = await runSync({ db: exec, connector, secrets, retry: { sleep: async () => {}, baseDelayMs: 1 } },
      { adAccountId: accountId, kind: "manual", dateFrom: "2026-01-01", dateTo: "2026-01-02" });
    expect(sync.status).toBe("succeeded");
    const rows = await exec.query(
      `select date::text, platform, spend_minor::text as spend, clicks::text, conversions::text, purchase_value_minor::text as value
       from metric_daily where ad_account_id = $1 order by date`, [accountId]);
    expect(rows).toEqual([
      { date: "2026-01-01", platform: "google_ads", spend: "10000", clicks: "30", conversions: "2.5000", value: "30001" },
      { date: "2026-01-02", platform: "google_ads", spend: "5000", clicks: "10", conversions: "1.0000", value: "9999" },
    ]);
    const rec = await reconcile({ db: exec, connector, secrets, retry: { sleep: async () => {} }, log: () => {} }, { syncRunId: sync.syncRunId });
    expect(rec.status).toBe("ok");
    expect(refreshCalls).toBe(1); // one access token for the sync and the reconciliation
  });

  it("GLIO's suggestions ignore Google Ads campaigns (read-only)", async () => {
    const out = await suggestForClient({ db: exec, secrets: vault }, { clientId, yesterday: "2026-01-02" });
    expect(out.created).toEqual([]);
    expect(out.skipped.map((s) => s.campaignId)).not.toContain("701");
  });

  it("the account picker accepts Google Ads (migration 0025)", async () => {
    const id = await createPendingConnection({ db: exec, secrets: vault }, {
      workspaceId: wsId, clientId, userId: owner, platform: "google_ads", accessToken: "google-refresh-other",
      accounts: [{ externalId: "3330000002~9990000001", name: "Test Google Account 2", currency: "SAR", timezone: "Asia/Riyadh" }, { externalId: ACCOUNT, name: null, currency: null, timezone: null }],
    });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("disconnecting never sends Google's token to TikTok's revoke, and deletes it", async () => {
    const revoked: string[] = [];
    const r = await disconnectAdAccount({ db: exec, secrets: vault, revoke: async (t) => { revoked.push(t); } },
      { workspaceId: wsId, clientId, adAccountId: accountId, userId: owner });
    expect(r.disconnected).toBe(true);
    expect(revoked).toEqual([]);
    expect(vault.has(ref)).toBe(false);
  });
});
