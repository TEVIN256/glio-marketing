import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, service, user } from "@glio/db/test-harness";
import {
  type SqlExecutor, TEMPLATE_ITEMS, applyProposals, detectTags, normaliseStoreUrl, proposalsFromData, proposalsFromScan, startOnboarding,
} from "../src/index.ts";

let db: TestDb;
let exec: SqlExecutor;
let owner: string;
let ws: string;
let client: string;

const items = async (c = client) => Object.fromEntries((await exec.query(
  "select item_key, status, status_source, evidence, waiting_on, blocks_launch from onboarding_items where client_id = $1", [c],
)).map((r) => [r.item_key, r]));

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (t, p) => db.as(service, (q) => q(t, p)), transaction: (fn) => db.as(service, fn) };
  owner = await db.createUser("onb-owner@example.test");
  ws = (await db.as(user(owner), (q) => q("select public.create_workspace('Test Agency ON', 'agency') as id")))[0]!.id;
  client = (await db.as(user(owner), (q) => q("insert into clients (workspace_id, name) values ($1, 'Test Client ON1') returning id", [ws])))[0]!.id;
});
afterAll(async () => {
  await db?.destroy();
});

describe("onboarding checklist (ADR-049)", () => {
  it("starts from a template, with who each row waits on and whether it blocks launch; a restart keeps what people entered", async () => {
    await startOnboarding(exec, { workspaceId: ws, clientId: client, template: "zid", storeUrl: "teststore.example.test", userId: owner });
    const [ob] = await exec.query("select template, store_url from client_onboarding where client_id = $1", [client]);
    expect(ob).toEqual({ template: "zid", store_url: "https://teststore.example.test/" });
    const rows = await items();
    expect(Object.keys(rows).sort()).toEqual([...TEMPLATE_ITEMS.zid].sort());
    expect(rows.zid_tracking).toMatchObject({ status: "not_started", waiting_on: "glio", blocks_launch: true });
    expect(rows.google_ads_billing).toMatchObject({ waiting_on: "client" });
    expect(rows.gtm).toBeUndefined(); // Zid uses its native tracking apps, not GTM

    await exec.query("update onboarding_items set status = 'blocked', note = 'Waiting for CR' where client_id = $1 and item_key = 'google_ads'", [client]);
    await startOnboarding(exec, { workspaceId: ws, clientId: client, template: "zid", storeUrl: null, userId: owner });
    expect((await items()).google_ads).toMatchObject({ status: "blocked" });
    const [audit] = await exec.query("select count(*)::int as n from audit_log where action = 'onboarding.started' and workspace_id = $1", [ws]);
    expect(audit!.n).toBe(2);
  });

  it("reads tag ids from a page, and only accepts https store addresses", () => {
    const html = `<script src="https://www.googletagmanager.com/gtag/js?id=G-ABC1234567"></script><script>gtag('config','AW-1234567890')</script>
      <script>!function(w,d,t){w.TiktokAnalyticsObject=t;ttq.load('C1');ttq.page()}(window,document,'ttq');</script>
      <script src="https://sc-static.net/scevent.min.js"></script><link href="https://media.zid.store/x.css">`;
    expect(detectTags(html)).toEqual({ platform: "zid", gtm: [], ga4: ["G-ABC1234567"], googleAds: ["AW-1234567890"], tiktok: true, meta: false, snapchat: true });
    expect(proposalsFromScan(detectTags(html), "teststore.example.test").map((p) => [p.key, p.status])).toEqual([
      ["ga4", "configured"], ["tiktok_events", "configured"], ["snapchat_events", "configured"], ["zid_tracking", "configured"],
    ]);
    expect(normaliseStoreUrl("http://shop.example.test/ar")).toBe("https://shop.example.test/ar");
    expect(() => normaliseStoreUrl("https://user:pw@shop.example.test")).toThrow(/website/);
    expect(() => normaliseStoreUrl("localhost")).toThrow(/website/);
  });

  it("verifies ad account rows from connected SAR/Riyadh accounts that spent; flags a wrong currency; never lowers or overrides people", async () => {
    // A TikTok account in SAR on Riyadh time with spend and purchases; a Snapchat account in USD.
    const tt = (await exec.query(
      `insert into ad_accounts (workspace_id, client_id, platform, external_id, name, currency, timezone, status)
       values ($1, $2, 'tiktok', 'test-tt-on1', 'Test TikTok', 'SAR', 'Asia/Riyadh', 'active') returning id`, [ws, client]))[0]!.id;
    await exec.query(
      `insert into ad_accounts (workspace_id, client_id, platform, external_id, name, currency, timezone, status)
       values ($1, $2, 'snapchat', 'test-snap-on1', 'Test Snap', 'USD', 'Asia/Riyadh', 'active')`, [ws, client]);
    const [run] = await exec.query(
      `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status)
       values ($1, $2, $3, 'tiktok', 'manual', '2026-11-20', '2026-11-20', 'succeeded') returning id`, [ws, client, tt]);
    const [raw] = await exec.query(
      `insert into raw_platform_payloads (workspace_id, client_id, ad_account_id, platform, endpoint, request_params, payload, payload_sha256, first_sync_run_id)
       values ($1, $2, $3, 'tiktok', '/x', '{}', '{}', repeat('a', 64), $4) returning id`, [ws, client, tt, run!.id]);
    await exec.query(
      `insert into metric_daily (workspace_id, client_id, ad_account_id, platform, level, entity_id, date, currency, spend_minor, conversions, purchase_value_minor, raw_payload_id, sync_run_id)
       values ($1, $2, $3, 'tiktok', 'campaign', 'c1', '2026-11-20', 'SAR', 50000, 4, 120000, $4, $5)`, [ws, client, tt, raw!.id, run!.id]);

    await exec.query("update onboarding_items set status = 'blocked' where client_id = $1 and item_key = 'meta_events'", [client]);
    await exec.query("update onboarding_items set status = 'verified', status_source = 'manual' where client_id = $1 and item_key = 'ga4'", [client]);

    const proposals = [
      ...await proposalsFromData(exec, client, "2026-12-01"),
      ...proposalsFromScan(detectTags("<script>gtag('config','G-ABC1234567');fbq('init','1')</script><script src='https://connect.facebook.net/en_US/fbevents.js'></script>"), "teststore.example.test"),
    ];
    await applyProposals(exec, client, proposals);
    const r = await items();
    expect(r.tiktok_ad_account).toMatchObject({ status: "verified", status_source: "auto" });
    expect(r.tiktok_ad_account.evidence).toContain("spent SAR 500.00 in 30 days");
    expect(r.tiktok_events).toMatchObject({ status: "verified" });
    expect(r.tiktok_events.evidence).toContain("4 purchases worth SAR 1200.00");
    expect(r.snapchat_ad_account).toMatchObject({ status: "configured" });
    expect(r.snapchat_ad_account.evidence).toContain("currency USD");
    expect(r.meta_events).toMatchObject({ status: "blocked" }); // a person's "blocked" stays
    expect(r.ga4).toMatchObject({ status: "verified", status_source: "manual" }); // never overwritten by a scan
    expect(r.glio_connected).toMatchObject({ status: "configured" }); // Meta and Google Ads aren't connected yet

    // A later check can't lower a row.
    await applyProposals(exec, client, [{ key: "tiktok_ad_account", status: "configured", evidence: "x" }]);
    expect((await items()).tiktok_ad_account).toMatchObject({ status: "verified" });
  });

  it("'connected to GLIO' is verified once every ad-account row in scope is verified", async () => {
    const c2 = (await db.as(user(owner), (q) => q("insert into clients (workspace_id, name) values ($1, 'Test Client ON2') returning id", [ws])))[0]!.id;
    await startOnboarding(exec, { workspaceId: ws, clientId: c2, template: "custom", storeUrl: null, userId: owner });
    await exec.query(
      "update onboarding_items set status = 'out_of_scope' where client_id = $1 and item_key in ('meta_ad_account', 'snapchat_ad_account')", [c2]);
    await exec.query("update onboarding_items set status = 'verified' where client_id = $1 and item_key = 'google_ads'", [c2]);
    await applyProposals(exec, c2, [
      { key: "tiktok_ad_account", status: "verified", evidence: "Connected to GLIO: Test (1), SAR, Riyadh time, spent SAR 1.00 in 30 days" },
      { key: "glio_connected", status: "configured", evidence: "Connected in GLIO: tiktok" },
    ]);
    expect((await items(c2)).glio_connected).toMatchObject({ status: "verified" });
  });
});
