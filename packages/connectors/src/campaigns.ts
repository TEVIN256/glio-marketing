import { decimalToMinor, minorToDecimalString } from "@glio/core";
import { DEMO_EXTERNAL_ID } from "./demo.ts";
import { type FetchLike, PlatformError } from "./types.ts";
import {
  TIKTOK_ADGROUP_BUDGET_PATH, TIKTOK_ADGROUP_FIELDS, TIKTOK_ADGROUP_GET_PATH, TIKTOK_API_BASE, TIKTOK_CAMPAIGN_FIELDS,
  TIKTOK_CAMPAIGN_GET_PATH, TIKTOK_CAMPAIGN_STATUS_PATH, TIKTOK_CAMPAIGN_UPDATE_PATH,
  type TikTokAdGroupListData, type TikTokCampaignListData, type TikTokEnvelope,
} from "./tiktok/api.ts";

/**
 * Campaign writes. Used ONLY by the approval executor (packages/sync
 * approvals.ts), never directly by pages or agents: every write is preceded by
 * an approved request, a guardrail check and a saved before-state.
 */

export type CampaignStatus = "ENABLE" | "DISABLE";

export interface CampaignState {
  campaignId: string;
  name: string | null;
  status: CampaignStatus | null;
  /** Daily budget in minor units of the account currency; null when the campaign has no daily budget. */
  budgetMinor: string | null;
  budgetMode: string | null;
}

export interface CampaignTarget {
  accessToken: string;
  advertiserId: string;
  campaignId: string;
  currency: string;
}

export interface AdGroupState {
  adgroupId: string;
  name: string | null;
  campaignId: string | null;
  status: string | null; // ENABLE | DISABLE | FROZEN
  /** Daily budget in minor units; null when the ad group has no daily budget (e.g. campaign budget). */
  budgetMinor: string | null;
  budgetMode: string | null;
  /** Daily budget scheduled for the next day, minor units; null when none is scheduled. */
  scheduledBudgetMinor: string | null;
}

export interface CampaignWriter {
  getCampaign(t: CampaignTarget): Promise<CampaignState>;
  setStatus(t: CampaignTarget, status: CampaignStatus): Promise<void>;
  setDailyBudget(t: CampaignTarget, budgetMinor: string): Promise<void>;
  /** Ad groups of the target campaign (optional: writers without ad-group support omit it). */
  getAdGroups?(t: CampaignTarget): Promise<AdGroupState[]>;
  /** Schedule an ad group's daily budget from the next day (TikTok /adgroup/budget/update/ scheduled_budget). */
  scheduleAdGroupDailyBudget?(t: CampaignTarget, adgroupId: string, budgetMinor: string): Promise<void>;
}

export class TikTokCampaignWriter implements CampaignWriter {
  constructor(private readonly fetch: FetchLike = globalThis.fetch as unknown as FetchLike, private readonly apiBase = TIKTOK_API_BASE) {}

  async getCampaign(t: CampaignTarget): Promise<CampaignState> {
    const url = new URL(this.apiBase + TIKTOK_CAMPAIGN_GET_PATH);
    url.searchParams.set("advertiser_id", t.advertiserId);
    url.searchParams.set("filtering", JSON.stringify({ campaign_ids: [t.campaignId] }));
    url.searchParams.set("fields", JSON.stringify(TIKTOK_CAMPAIGN_FIELDS));
    const res = await this.fetch(url.toString(), { method: "GET", headers: { "Access-Token": t.accessToken } });
    const data = await envelope<TikTokCampaignListData>(res, TIKTOK_CAMPAIGN_GET_PATH, t.accessToken);
    const c = data.list?.find((x) => String(x.campaign_id) === t.campaignId);
    if (!c) throw new PlatformError("TikTok did not return the campaign", "tiktok", "campaign_not_found", false);
    const status = c.operation_status === "ENABLE" || c.operation_status === "DISABLE" ? c.operation_status : null;
    const daily = c.budget_mode === "BUDGET_MODE_DAY" && c.budget !== null && c.budget !== undefined && String(c.budget) !== "";
    return {
      campaignId: t.campaignId,
      name: c.campaign_name ?? null,
      status,
      budgetMinor: daily ? String(decimalToMinor(String(c.budget), t.currency)) : null,
      budgetMode: c.budget_mode ?? null,
    };
  }

  async setStatus(t: CampaignTarget, status: CampaignStatus): Promise<void> {
    await this.post(TIKTOK_CAMPAIGN_STATUS_PATH, t.accessToken, {
      advertiser_id: t.advertiserId, campaign_ids: [t.campaignId], operation_status: status,
    });
  }

  async setDailyBudget(t: CampaignTarget, budgetMinor: string): Promise<void> {
    await this.post(TIKTOK_CAMPAIGN_UPDATE_PATH, t.accessToken, {
      advertiser_id: t.advertiserId, campaign_id: t.campaignId, budget: Number(minorToDecimalString(BigInt(budgetMinor), t.currency)),
    });
  }

  async getAdGroups(t: CampaignTarget): Promise<AdGroupState[]> {
    const url = new URL(this.apiBase + TIKTOK_ADGROUP_GET_PATH);
    url.searchParams.set("advertiser_id", t.advertiserId);
    url.searchParams.set("filtering", JSON.stringify({ campaign_ids: [t.campaignId] }));
    url.searchParams.set("fields", JSON.stringify(TIKTOK_ADGROUP_FIELDS));
    url.searchParams.set("page_size", "1000");
    const res = await this.fetch(url.toString(), { method: "GET", headers: { "Access-Token": t.accessToken } });
    const data = await envelope<TikTokAdGroupListData>(res, TIKTOK_ADGROUP_GET_PATH, t.accessToken);
    const money = (v: unknown) => (v === null || v === undefined || String(v) === "" ? null : decimalToMinor(String(v), t.currency));
    return (data.list ?? [])
      .filter((g) => g.campaign_id === undefined || g.campaign_id === null || String(g.campaign_id) === t.campaignId)
      .map((g) => {
        // Ads Manager's ad-group "Daily" budget is BUDGET_MODE_DAY or BUDGET_MODE_DYNAMIC_DAILY_BUDGET (a weekly average,
        // a day can spend up to 125%); /adgroup/budget/update/ scheduled_budget changes either (ADR-045).
        const daily = g.budget_mode === "BUDGET_MODE_DAY" || g.budget_mode === "BUDGET_MODE_DYNAMIC_DAILY_BUDGET" ? money(g.budget) : null;
        const scheduled = money(g.scheduled_budget);
        return {
          adgroupId: String(g.adgroup_id), name: g.adgroup_name ?? null, campaignId: g.campaign_id ? String(g.campaign_id) : t.campaignId,
          status: g.operation_status ?? null, budgetMinor: daily !== null && daily > 0n ? String(daily) : null,
          budgetMode: g.budget_mode ?? null, scheduledBudgetMinor: scheduled !== null && scheduled > 0n ? String(scheduled) : null,
        };
      });
  }

  async scheduleAdGroupDailyBudget(t: CampaignTarget, adgroupId: string, budgetMinor: string): Promise<void> {
    await this.post(TIKTOK_ADGROUP_BUDGET_PATH, t.accessToken, {
      advertiser_id: t.advertiserId,
      scheduled_budget: [{ adgroup_id: adgroupId, scheduled_budget: Number(minorToDecimalString(BigInt(budgetMinor), t.currency)) }],
    });
  }

  private async post(path: string, accessToken: string, body: unknown): Promise<void> {
    const res = await this.fetch(this.apiBase + path, {
      method: "POST", headers: { "Access-Token": accessToken, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    await envelope<unknown>(res, path, accessToken);
  }
}

async function envelope<T>(res: { status: number; json(): Promise<unknown> }, path: string, token: string): Promise<T> {
  if (res.status === 429 || res.status >= 500) throw new PlatformError(`TikTok ${path} returned HTTP ${res.status}`, "tiktok", `http_${res.status}`, true);
  if (res.status !== 200) throw new PlatformError(`TikTok ${path} returned HTTP ${res.status}`, "tiktok", `http_${res.status}`, false);
  const body = (await res.json()) as TikTokEnvelope<T>;
  if (typeof body?.code !== "number") throw new PlatformError(`TikTok ${path} returned an unexpected body`, "tiktok", "bad_shape", false);
  if (body.code !== 0) {
    const msg = String(body.message ?? "").split(token).join("[redacted]").replace(/\s+/g, " ").slice(0, 300);
    throw new PlatformError(`TikTok ${path} error ${body.code}: ${msg}`, "tiktok", `tiktok_${body.code}`, false);
  }
  return (body.data ?? {}) as T;
}

/**
 * DEMO ONLY: the synthetic account's campaigns. Nothing is sent anywhere; the
 * "current" state is the last executed change for that campaign (passed in by
 * the executor from its own records), else a fixed synthetic default.
 */
export class DemoCampaignWriter implements CampaignWriter {
  constructor(
    private readonly lastKnown: (campaignId: string) => Promise<CampaignState | null>,
    /** Synthetic ad groups per campaign (tests); none by default. */
    private readonly adGroups: (campaignId: string) => Promise<AdGroupState[]> = async () => [],
  ) {}
  static readonly DEFAULT_BUDGET_MINOR = "15000"; // SAR 150.00, synthetic

  async getCampaign(t: CampaignTarget): Promise<CampaignState> {
    if (t.advertiserId !== DEMO_EXTERNAL_ID) throw new PlatformError("Not the demo account", "tiktok", "not_demo", false);
    return (await this.lastKnown(t.campaignId)) ?? {
      campaignId: t.campaignId, name: null, status: "ENABLE", budgetMinor: DemoCampaignWriter.DEFAULT_BUDGET_MINOR, budgetMode: "BUDGET_MODE_DAY",
    };
  }
  async setStatus(): Promise<void> {}
  async setDailyBudget(): Promise<void> {}
  async getAdGroups(t: CampaignTarget): Promise<AdGroupState[]> {
    if (t.advertiserId !== DEMO_EXTERNAL_ID) throw new PlatformError("Not the demo account", "tiktok", "not_demo", false);
    return this.adGroups(t.campaignId);
  }
  async scheduleAdGroupDailyBudget(_t: CampaignTarget, _adgroupId: string, _budgetMinor: string): Promise<void> {}
}
