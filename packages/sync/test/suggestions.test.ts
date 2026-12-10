import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, superuser, user } from "@glio/db/test-harness";
import { type CampaignTarget, DEMO_EXTERNAL_ID, DemoCampaignWriter, TikTokConnector, demoTikTokFetch } from "@glio/connectors";
import {
  type Evidence, InMemorySecretStore, ROAS_RULES_AGENT, RULES_AGENT, type SqlExecutor, executeApproval, runSync, suggestForClient,
  undoApproval,
} from "../src/index.ts";

/**
 * GLIO suggestions (rules v1) on synthetic demo data: the right rule fires for
 * the right campaign, every number in the evidence equals the stored metrics,
 * nothing is executed, no duplicates, guardrails respected, and an approved
 * suggestion goes through the normal executor.
 */

const WINDOW = { from: "2026-11-10", to: "2026-11-16" };
let db: TestDb;
let exec: SqlExecutor;
let owner: string;
let ws: string;
const secrets = new InMemorySecretStore();
const deps = () => ({ db: exec, secrets });

/** A client with the demo account; each in its own workspace (an ad account belongs to one client per workspace). */
async function demoClient(name: string): Promise<{ client: string; account: string }> {
  ws = (await db.as(user(owner), (q) => q("select public.create_workspace($1, 'agency') as id", [`Test Agency ${name}`])))[0]!.id;
  const [c] = await db.as(user(owner), (q) => q("insert into clients (workspace_id, name) values ($1, $2) returning id", [ws, name]));
  const [a] = await db.as({ kind: "service" }, (q) => q(
    "insert into ad_accounts (workspace_id, client_id, platform, external_id, currency, status) values ($1, $2, 'tiktok', $3, 'SAR', 'active') returning id",
    [ws, c!.id, DEMO_EXTERNAL_ID]));
  await exec.query("insert into ad_account_credentials (ad_account_id, workspace_id, secret_ref) values ($1, $2, 'demo://synthetic')", [a!.id, ws]);
  const sync = await runSync(
    { db: exec, connector: new TikTokConnector({ fetch: demoTikTokFetch }), secrets, retry: { sleep: async () => {} } },
    { adAccountId: a!.id, kind: "manual", dateFrom: WINDOW.from, dateTo: WINDOW.to },
  );
  expect(sync.status).toBe("succeeded");
  return { client: c!.id, account: a!.id };
}
const requests = (client: string) => db.as(superuser, (q) => q(
  "select id, kind, status, target_id, payload, requested_by, requested_by_agent, reason from approval_requests where client_id = $1 order by target_id", [client]));

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (t, p) => db.as({ kind: "service" }, (q) => q(t, p)), transaction: (fn) => db.as({ kind: "service" }, fn) };
  owner = await db.createUser("owner-sg@example.test");
  await secrets.put("demo://synthetic", "demo-token-not-real");
});

afterAll(async () => {
  await db?.destroy();
});

describe("suggestion rules v1", () => {
  let client: string;

  it("pauses the campaign with spend and no conversions, cuts the expensive one, raises the strong one; leaves A and B alone", async () => {
    ({ client } = await demoClient("Test Client SG1"));
    const out = await suggestForClient(deps(), { clientId: client, yesterday: WINDOW.to });
    expect(out.created.map((c) => [c.campaignId, c.rule]).sort()).toEqual([
      ["demo-campaign-c", "pause_no_conversions"],
      ["demo-campaign-d", "raise_budget_low_cpa"],
      ["demo-campaign-e", "cut_budget_high_cpa"],
    ]);
    const rows = await requests(client);
    expect(rows.every((r) => r.status === "pending" && r.requested_by === null && r.requested_by_agent === RULES_AGENT)).toBe(true);
    const byTarget = Object.fromEntries(rows.map((r) => [r.target_id, r]));
    expect(byTarget["demo-campaign-c"]!.kind).toBe("campaign.pause");
    expect(byTarget["demo-campaign-d"]!.payload.budget_minor).toBe("18000"); // SAR 150 + 20%
    expect(byTarget["demo-campaign-e"]!.payload.budget_minor).toBe("12000"); // SAR 150 - 20%
    // Every other campaign says why it got no suggestion, with the numbers it was judged on.
    const byId = Object.fromEntries(out.skipped.map((k) => [k.campaignId, k]));
    for (const id of ["demo-campaign-a", "demo-campaign-b"]) {
      expect(byId[id]?.reason, id).toMatch(/^(within_range|below_min_spend|high_cpa_too_few_conversions|low_cpa_too_few_conversions)$/);
      expect(byId[id]!.detail).toMatchObject({ currency: "SAR" });
      expect(BigInt(byId[id]!.detail!.spendMinor)).toBeGreaterThan(0n);
    }
    expect(Object.keys(byId)).not.toContain("demo-campaign-c");
  });

  it("every number in the evidence equals the stored metrics", async () => {
    for (const r of await requests(client)) {
      const e = r.payload.evidence as Evidence;
      const [m] = await db.as(superuser, (q) => q(
        `select sum(spend_minor)::text as spend, trim(trailing '.' from trim(trailing '0' from sum(conversions)::text)) as conv
         from metric_daily where client_id = $1 and entity_id = $2 and date between $3 and $4`,
        [client, r.target_id, WINDOW.from, WINDOW.to]));
      expect(e.spend_minor).toBe(m!.spend);
      expect(e.conversions).toBe(m!.conv === "" ? "0" : m!.conv);
      expect(e.window).toEqual(WINDOW);
      expect(r.reason).toContain(`${WINDOW.from} to ${WINDOW.to}`);
    }
  });

  it("running again creates nothing new while requests are open", async () => {
    const out = await suggestForClient(deps(), { clientId: client, yesterday: WINDOW.to });
    expect(out.created).toEqual([]);
    expect(out.skipped.filter((s) => s.reason === "open_or_recent_request").map((s) => s.campaignId).sort())
      .toEqual(["demo-campaign-c", "demo-campaign-d", "demo-campaign-e"]);
  });

  it("an approved suggestion runs through the normal executor; a rejected one isn't suggested again for 7 days", async () => {
    const rows = await requests(client);
    const pause = rows.find((r) => r.target_id === "demo-campaign-c")!;
    const cut = rows.find((r) => r.target_id === "demo-campaign-e")!;
    await db.as(user(owner), (q) => q("select public.decide_approval($1, true)", [pause.id]));
    expect(await executeApproval(deps(), { approvalId: pause.id, executedBy: owner })).toMatchObject({ status: "executed", after: { status: "DISABLE" } });
    await db.as(user(owner), (q) => q("select public.decide_approval($1, false, 'not now')", [cut.id]));

    const out = await suggestForClient(deps(), { clientId: client, yesterday: WINDOW.to });
    expect(out.created).toEqual([]);
    const audit = await db.as(superuser, (q) => q("select count(*)::int as n from audit_log where action = 'approval.suggested' and actor_kind = 'agent'"));
    expect(audit[0]!.n).toBe(3);
  });

  it("raises are limited by the client's safety limits, and say so", async () => {
    const { client: c2 } = await demoClient("Test Client SG2");
    await db.as(user(owner), (q) => q(
      "insert into client_guardrails (workspace_id, client_id, max_daily_budget_minor, max_budget_increase_pct) values ($1, $2, 16000, 50)", [ws, c2]));
    await suggestForClient(deps(), { clientId: c2, yesterday: WINDOW.to });
    const raise = (await requests(c2)).find((r) => r.target_id === "demo-campaign-d")!;
    expect(raise.payload.budget_minor).toBe("16000");
    expect(raise.payload.evidence.limited_by_guardrail).toBe(true);
  });

  it("campaigns of inactive (disconnected) accounts are not judged", async () => {
    const { client: c3 } = await demoClient("Test Client SG3");
    await exec.query("update ad_accounts set status = 'disconnected' where client_id = $1", [c3]);
    const out = await suggestForClient(deps(), { clientId: c3, yesterday: WINDOW.to });
    expect(out.created).toEqual([]);
  });
});

describe("per-client suggestion settings (migration 0010)", () => {
  it("switched off: nothing is suggested for that client", async () => {
    const { client: c } = await demoClient("Test Client SG4");
    await db.as(user(owner), (q) => q("insert into suggestion_settings (workspace_id, client_id, enabled) values ($1, $2, false)", [ws, c]));
    const out = await suggestForClient(deps(), { clientId: c, yesterday: WINDOW.to });
    expect(out).toMatchObject({ disabled: true, created: [] });
  });

  it("the client's own thresholds are used, and recorded in the evidence", async () => {
    const { client: c } = await demoClient("Test Client SG5");
    // Pause only above SAR 100,000 (C never gets there); budget step 10%.
    await db.as(user(owner), (q) => q(
      "insert into suggestion_settings (workspace_id, client_id, pause_min_spend_major, step_pct) values ($1, $2, 100000, 10)", [ws, c]));
    const out = await suggestForClient(deps(), { clientId: c, yesterday: WINDOW.to });
    expect(out.created.map((x) => x.rule).sort()).toEqual(["cut_budget_high_cpa", "raise_budget_low_cpa"]);
    const rows = await requests(c);
    const raise = rows.find((r) => r.target_id === "demo-campaign-d")!;
    expect(raise.payload.budget_minor).toBe("16500"); // SAR 150 + 10%
    expect(raise.payload.evidence.thresholds.step_pct).toBe(10);
  });

  it("analysts and client viewers can't change the settings; values out of range are refused", async () => {
    const analyst = await db.createUser("analyst-sg@example.test");
    await db.as(user(owner), (q) => q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'analyst')", [ws, analyst]));
    const [c] = await db.as(user(owner), (q) => q("select id from clients where workspace_id = $1 limit 1", [ws]));
    expect(await db.as(user(analyst), (q) => q("update suggestion_settings set step_pct = 50 where client_id = $1 returning client_id", [c!.id]))).toEqual([]);
    await expect(db.as(user(owner), (q) => q("update suggestion_settings set step_pct = 90 where client_id = $1", [c!.id]))).rejects.toThrow(/check constraint/);
  });
});

describe("ROAS rules (ADR-044): clients with a gross margin", () => {
  const withMargin = async (name: string, margin: number) => {
    const r = await demoClient(name);
    await db.as(user(owner), (q) => q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, $3)", [ws, r.client, margin]));
    return r;
  };
  /** The demo campaigns' 7-day totals, straight from metric_daily (the oracle). */
  const totals = async (account: string) => Object.fromEntries((await exec.query(
    `select entity_id, sum(spend_minor)::text as spend, sum(purchase_value_minor)::text as value, sum(conversions)::text as conv
     from metric_daily where ad_account_id = $1 and level = 'campaign' and date between $2 and $3 group by entity_id`,
    [account, WINDOW.from, WINDOW.to])).map((r) => [r.entity_id, { spend: BigInt(r.spend), value: BigInt(r.value), conv: Number(r.conv) }]));

  it("40% margin (break-even 2.5x): no cost-per-conversion rules; strong campaigns not raised unless budget-limited", async () => {
    const { client, account } = await withMargin("Test Client ROAS1", 40);
    const out = await suggestForClient(deps(), { clientId: client, yesterday: WINDOW.to });
    expect(out.created.map((c) => c.rule).filter((r) => r === "cut_budget_high_cpa" || r === "raise_budget_low_cpa")).toEqual([]);
    const t = await totals(account);
    for (const k of out.skipped) {
      const m = t[k.campaignId]!;
      expect(k.detail?.breakEvenX100, k.campaignId).toBe(250);
      if (k.reason === "not_budget_limited") expect(m.value * 4000n >= 2n * 10_000n * m.spend, k.campaignId).toBe(true);
      if (k.reason === "roas_within_range") {
        expect(m.value * 4000n >= 10_000n * m.spend && m.value * 4000n < 2n * 10_000n * m.spend, k.campaignId).toBe(true);
      }
    }
    expect(out.skipped.some((k) => k.reason === "not_budget_limited")).toBe(true); // demo budgets are SAR 150, daily spend far below
  });

  it("a low margin (break-even 20x) cuts the campaigns below it, with ROAS and break-even in the evidence", async () => {
    const { client, account } = await withMargin("Test Client ROAS2", 5);
    const out = await suggestForClient(deps(), { clientId: client, yesterday: WINDOW.to });
    const cuts = out.created.filter((c) => c.rule === "cut_budget_low_roas");
    expect(cuts.length).toBeGreaterThan(0);
    const t = await totals(account);
    const rows = Object.fromEntries((await requests(client)).map((r) => [r.target_id, r]));
    for (const c of cuts) {
      const m = t[c.campaignId]!;
      expect(m.value * 500n < 10_000n * m.spend, c.campaignId).toBe(true); // really below 20x
      const r = rows[c.campaignId]!;
      expect(r.requested_by_agent).toBe(ROAS_RULES_AGENT);
      const e = r.payload.evidence as Evidence;
      expect(e).toMatchObject({ version: 2, rule: "cut_budget_low_roas", break_even_roas_x100: 2000, gross_margin_pct: "5.00", purchase_value_minor: String(m.value) });
      expect(r.reason).toMatch(/^ROAS \d+\.\d{2} is below break-even 20\.00/);
    }
  });

  it("raises a high-ROAS campaign only when it spent >= 90% of its daily budget on >= 5 of 7 days", async () => {
    const { client } = await withMargin("Test Client ROAS3", 40);
    // Demo campaign D spends SAR 50.60, 124.80, 46.80, 123.06, 19.27, 23.40, 28.56: with a SAR 30 budget, 5 days are >= SAR 27.
    const budgetOf = (id: string) => (id === "demo-campaign-d" ? "3000" : "15000");
    const writerFor = () => new DemoCampaignWriter(async (campaignId) => ({
      campaignId, name: null, status: "ENABLE", budgetMinor: budgetOf(campaignId), budgetMode: "BUDGET_MODE_DAY",
    }));
    const out = await suggestForClient({ ...deps(), writerFor }, { clientId: client, yesterday: WINDOW.to });
    expect(out.created.find((c) => c.campaignId === "demo-campaign-d")?.rule).toBe("raise_budget_high_roas");
    const r = (await requests(client)).find((x) => x.target_id === "demo-campaign-d")!;
    const e = r.payload.evidence as Evidence;
    expect(e).toMatchObject({ rule: "raise_budget_high_roas", days_at_budget: 5, current_budget_minor: "3000", new_budget_minor: "3600" });
    expect(r.payload.budget_minor).toBe("3600"); // SAR 30 + 20%
  });
});

describe("ad-group budgets (ADR-045): campaign without a budget, one active ad group", () => {
  // Campaign budgets "no limit"; demo campaign D's only active ad group has SAR 30/day (5 of 7 days at >= SAR 27).
  const noCampaignBudget = async (campaignId: string) => ({ campaignId, name: null, status: "ENABLE" as const, budgetMinor: null, budgetMode: "BUDGET_MODE_INFINITE" });
  const groups = (extraActive = false, mode = "BUDGET_MODE_DAY") => async (campaignId: string) => campaignId !== "demo-campaign-d" ? [] : [
    { adgroupId: "test-ag-d1", name: "Test Ad Group D1", campaignId, status: "ENABLE", budgetMinor: mode === "BUDGET_MODE_TOTAL" ? null : "3000", budgetMode: mode, scheduledBudgetMinor: null },
    { adgroupId: "test-ag-d2", name: "Test Ad Group D2", campaignId, status: extraActive ? "ENABLE" : "DISABLE", budgetMinor: "50000", budgetMode: "BUDGET_MODE_DAY", scheduledBudgetMinor: null },
  ];

  it("proposes the raise on the ad group, scheduled from tomorrow; executes and undoes through the executor", async () => {
    const { client } = await (async () => {
      const r = await demoClient("Test Client AG1");
      await db.as(user(owner), (q) => q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, 40)", [ws, r.client]));
      return r;
    })();
    let scheduled: string | null = null;
    const writerFor = () => {
      const w = new DemoCampaignWriter(noCampaignBudget, async (id) => (await groups()(id)).map((g) => ({ ...g, scheduledBudgetMinor: g.adgroupId === "test-ag-d1" ? scheduled : null })));
      const orig = w.scheduleAdGroupDailyBudget.bind(w);
      w.scheduleAdGroupDailyBudget = async (t: CampaignTarget, ag: string, b: string) => { scheduled = b; return orig(t, ag, b); };
      return w;
    };
    const d = { ...deps(), writerFor };
    const out = await suggestForClient(d, { clientId: client, yesterday: WINDOW.to });
    expect(out.created.find((c) => c.campaignId === "demo-campaign-d")?.rule).toBe("raise_budget_high_roas");
    const [r] = await db.as(superuser, (q) => q(
      "select id, kind, target_type, target_id, target_name, payload, reason from approval_requests where client_id = $1 and target_id = 'test-ag-d1'", [client]));
    expect(r).toMatchObject({ kind: "adgroup.budget", target_type: "adgroup", target_name: "Test Ad Group D1" });
    expect(r!.payload).toMatchObject({ budget_minor: "3600", campaign_id: "demo-campaign-d" });
    expect(r!.payload.evidence).toMatchObject({ adgroup_id: "test-ag-d1", current_budget_minor: "3000", days_at_budget: 5, scheduled: true });
    expect(r!.reason).toMatch(/for ad group Test Ad Group D1, from 00:00 tomorrow\.$/);

    await db.as(user(owner), (q) => q("select public.decide_approval($1, true)", [r!.id]));
    const ran = await executeApproval(d, { approvalId: r!.id, executedBy: owner });
    expect(ran.status).toBe("executed");
    expect(scheduled).toBe("3600");
    expect(ran.after).toMatchObject({ adgroupId: "test-ag-d1", budgetMinor: "3000", scheduledBudgetMinor: "3600" });

    // Approving again (a copy) after the budget moved in Ads Manager: refused, so their change isn't undone.
    const { client: c3 } = await demoClient("Test Client AG4");
    await db.as(user(owner), (q) => q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, 40)", [ws, c3]));
    await suggestForClient({ ...d, writerFor: () => new DemoCampaignWriter(noCampaignBudget, groups()) }, { clientId: c3, yesterday: WINDOW.to });
    const [r3] = await db.as(superuser, (q) => q("select id from approval_requests where client_id = $1 and target_id = 'test-ag-d1' and status = 'pending'", [c3]));
    await db.as(user(owner), (q) => q("select public.decide_approval($1, true)", [r3!.id]));
    const moved = { ...d, writerFor: () => new DemoCampaignWriter(noCampaignBudget, async (id) => (await groups()(id)).map((g) => ({ ...g, budgetMinor: "4500" }))) };
    expect(await executeApproval(moved, { approvalId: r3!.id, executedBy: owner })).toMatchObject({ status: "failed", errorCode: "BUDGET_CHANGED" });
    const pendingChange = { ...d, writerFor: () => new DemoCampaignWriter(noCampaignBudget, async (id) => (await groups()(id)).map((g) => ({ ...g, scheduledBudgetMinor: "2000" }))) };
    const { client: c4 } = await demoClient("Test Client AG5");
    await db.as(user(owner), (q) => q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, 40)", [ws, c4]));
    expect((await suggestForClient(pendingChange, { clientId: c4, yesterday: WINDOW.to })).skipped.find((k) => k.campaignId === "demo-campaign-d")?.reason)
      .toBe("adgroup_change_scheduled");

    const undo = await undoApproval(d, { approvalId: r!.id, userId: owner });
    expect(undo.status).toBe("executed");
    expect(scheduled).toBe("3000"); // the old budget scheduled back
    // A new check doesn't suggest the same campaign again (cooldown counts the ad-group request for its campaign).
    const again = await suggestForClient(d, { clientId: client, yesterday: WINDOW.to });
    expect(again.created.find((c) => c.campaignId === "demo-campaign-d")).toBeUndefined();
  });

  it("several active ad groups, or ad groups that can't be read: no suggestion, with the reason", async () => {
    const { client: c1 } = await demoClient("Test Client AG2");
    await db.as(user(owner), (q) => q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, 40)", [ws, c1]));
    const several = await suggestForClient({ ...deps(), writerFor: () => new DemoCampaignWriter(noCampaignBudget, groups(true)) }, { clientId: c1, yesterday: WINDOW.to });
    expect(several.skipped.find((k) => k.campaignId === "demo-campaign-d")?.reason).toBe("several_active_ad_groups");
    const lifetime = await suggestForClient({ ...deps(), writerFor: () => new DemoCampaignWriter(noCampaignBudget, groups(false, "BUDGET_MODE_TOTAL")) }, { clientId: c1, yesterday: WINDOW.to });
    expect(lifetime.skipped.find((k) => k.campaignId === "demo-campaign-d")?.reason).toBe("adgroup_no_daily_budget");
    const none = await suggestForClient({ ...deps(), writerFor: () => new DemoCampaignWriter(noCampaignBudget, async () => []) }, { clientId: c1, yesterday: WINDOW.to });
    expect(none.skipped.find((k) => k.campaignId === "demo-campaign-d")?.reason).toBe("no_active_ad_group");

    const { client: c2 } = await demoClient("Test Client AG3");
    await db.as(user(owner), (q) => q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, 40)", [ws, c2]));
    const denied = await suggestForClient({ ...deps(), writerFor: () => new DemoCampaignWriter(noCampaignBudget, async () => { throw new Error("tiktok_40001"); }) },
      { clientId: c2, yesterday: WINDOW.to });
    expect(denied.skipped.find((k) => k.campaignId === "demo-campaign-d")?.reason).toBe("adgroups_unavailable");

    // An average ("dynamic") daily budget is adjusted the same way, and the reason says it is an average.
    const dynamic = await suggestForClient({ ...deps(), writerFor: () => new DemoCampaignWriter(noCampaignBudget, groups(false, "BUDGET_MODE_DYNAMIC_DAILY_BUDGET")) },
      { clientId: c2, yesterday: WINDOW.to });
    expect(dynamic.created.find((c) => c.campaignId === "demo-campaign-d")?.rule).toBe("raise_budget_high_roas");
    const [r] = await db.as(superuser, (q) => q("select payload, reason from approval_requests where client_id = $1 and target_id = 'test-ag-d1'", [c2]));
    expect(r!.payload.evidence).toMatchObject({ average_daily_budget: true, current_budget_minor: "3000" });
    expect(r!.reason).toContain("average daily budget");
  });
});

