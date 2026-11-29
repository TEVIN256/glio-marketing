import { describe, expect, it } from "vitest";
import { type FetchLike, TikTokCampaignWriter } from "../src/index.ts";

/** SYNTHETIC responses shaped after TikTok v1.3 "Get ad groups" and "Update the budgets of ad groups". */
const target = { accessToken: "tt-token", advertiserId: "test-adv-1", campaignId: "test-camp-1", currency: "SAR" };

describe("TikTok ad groups (read + scheduled daily budget)", () => {
  it("reads the campaign's ad groups with their daily and scheduled budgets", async () => {
    let url = "";
    const fetch: FetchLike = async (u, init) => {
      url = u;
      expect(init?.headers?.["Access-Token"]).toBe("tt-token");
      return { status: 200, json: async () => ({ code: 0, message: "OK", data: { list: [
        { adgroup_id: "test-ag-1", adgroup_name: "Test Ad Group One", campaign_id: "test-camp-1", operation_status: "ENABLE", budget: 1000, budget_mode: "BUDGET_MODE_DAY", scheduled_budget: 0 },
        { adgroup_id: "test-ag-2", adgroup_name: "Test Ad Group Two", campaign_id: "test-camp-1", operation_status: "DISABLE", budget: "750.00", budget_mode: "BUDGET_MODE_DAY", scheduled_budget: 900 },
        { adgroup_id: "test-ag-3", campaign_id: "test-camp-1", operation_status: "ENABLE", budget: 0, budget_mode: "BUDGET_MODE_INFINITE" },
        { adgroup_id: "test-ag-4", campaign_id: "test-camp-1", operation_status: "ENABLE", budget: 1000, budget_mode: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET" },
        { adgroup_id: "test-ag-5", campaign_id: "test-camp-1", operation_status: "ENABLE", budget: 9000, budget_mode: "BUDGET_MODE_TOTAL" },
      ] } }) };
    };
    const groups = await new TikTokCampaignWriter(fetch).getAdGroups(target);
    const q = new URL(url);
    expect(q.pathname).toBe("/open_api/v1.3/adgroup/get/");
    expect(JSON.parse(q.searchParams.get("filtering")!)).toEqual({ campaign_ids: ["test-camp-1"] });
    expect(JSON.parse(q.searchParams.get("fields")!)).toEqual(expect.arrayContaining(["adgroup_id", "budget", "budget_mode", "scheduled_budget", "operation_status"]));
    expect(groups).toEqual([
      { adgroupId: "test-ag-1", name: "Test Ad Group One", campaignId: "test-camp-1", status: "ENABLE", budgetMinor: "100000", budgetMode: "BUDGET_MODE_DAY", scheduledBudgetMinor: null },
      { adgroupId: "test-ag-2", name: "Test Ad Group Two", campaignId: "test-camp-1", status: "DISABLE", budgetMinor: "75000", budgetMode: "BUDGET_MODE_DAY", scheduledBudgetMinor: "90000" },
      { adgroupId: "test-ag-3", name: null, campaignId: "test-camp-1", status: "ENABLE", budgetMinor: null, budgetMode: "BUDGET_MODE_INFINITE", scheduledBudgetMinor: null },
      // Ads Manager's "Daily" is often the dynamic (average) daily budget; a lifetime budget is not a daily one.
      { adgroupId: "test-ag-4", name: null, campaignId: "test-camp-1", status: "ENABLE", budgetMinor: "100000", budgetMode: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET", scheduledBudgetMinor: null },
      { adgroupId: "test-ag-5", name: null, campaignId: "test-camp-1", status: "ENABLE", budgetMinor: null, budgetMode: "BUDGET_MODE_TOTAL", scheduledBudgetMinor: null },
    ]);
  });

  it("schedules a daily budget with /adgroup/budget/update/ (never the full-replacement /adgroup/update/)", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetch: FetchLike = async (u, init) => {
      calls.push({ url: u, body: JSON.parse(init?.body ?? "{}") });
      return { status: 200, json: async () => ({ code: 0, message: "OK", data: {} }) };
    };
    await new TikTokCampaignWriter(fetch).scheduleAdGroupDailyBudget(target, "test-ag-1", "120000");
    expect(calls).toEqual([{
      url: "https://business-api.tiktok.com/open_api/v1.3/adgroup/budget/update/",
      body: { advertiser_id: "test-adv-1", scheduled_budget: [{ adgroup_id: "test-ag-1", scheduled_budget: 1200 }] },
    }]);
  });

  it("a refused permission is an error, not an empty list", async () => {
    const fetch: FetchLike = async () => ({ status: 200, json: async () => ({ code: 40001, message: "No permission to operate on the ad group" }) });
    await expect(new TikTokCampaignWriter(fetch).getAdGroups(target)).rejects.toMatchObject({ code: "tiktok_40001" });
  });
});
