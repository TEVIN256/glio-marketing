import { DEMO_EXTERNAL_ID } from "@glio/connectors";
import { minorToDecimalString } from "@glio/core";
import type { SqlExecutor } from "./sql.ts";

/**
 * Client onboarding checklist (ADR-049), GLIO team only.
 *
 * A template (how the client sells: Zid, Salla, custom site, app) gives the standard rows. People
 * set statuses; automatic checks can only RAISE a row (not started → configured → verified) and
 * never touch a row someone marked blocked, out of scope or verified by hand. Every automatic
 * change records what was seen (`evidence`) and comes from stored data or the store's public page.
 */

export type OnboardingTemplate = "zid" | "salla" | "custom" | "app";
export type ItemStatus = "not_started" | "configured" | "verified" | "blocked" | "out_of_scope";
export type WaitingOn = "glio" | "client" | "developer" | "ads_team";

export const TEMPLATES: readonly OnboardingTemplate[] = ["zid", "salla", "custom", "app"];
export const ITEM_STATUSES: readonly ItemStatus[] = ["not_started", "configured", "verified", "blocked", "out_of_scope"];
export const WAITING_ON: readonly WaitingOn[] = ["glio", "client", "developer", "ads_team"];

interface ItemDef { waitingOn: WaitingOn; blocksLaunch: boolean }

/** Every checklist item GLIO knows; labels live in the web app's dictionary (onb_<key>). */
export const ITEMS: Record<string, ItemDef> = {
  ga4: { waitingOn: "glio", blocksLaunch: true },
  google_ads: { waitingOn: "glio", blocksLaunch: true },
  google_ads_billing: { waitingOn: "client", blocksLaunch: true },
  zid_tracking: { waitingOn: "glio", blocksLaunch: true },
  salla_tracking: { waitingOn: "glio", blocksLaunch: true },
  gtm: { waitingOn: "developer", blocksLaunch: true },
  mmp: { waitingOn: "developer", blocksLaunch: true },
  firebase: { waitingOn: "developer", blocksLaunch: true },
  search_console: { waitingOn: "glio", blocksLaunch: false },
  merchant_center: { waitingOn: "glio", blocksLaunch: false },
  business_profile: { waitingOn: "client", blocksLaunch: false },
  tiktok_ad_account: { waitingOn: "glio", blocksLaunch: true },
  tiktok_account_link: { waitingOn: "client", blocksLaunch: true },
  tiktok_events: { waitingOn: "glio", blocksLaunch: true },
  meta_ad_account: { waitingOn: "glio", blocksLaunch: true },
  meta_page: { waitingOn: "client", blocksLaunch: true },
  meta_events: { waitingOn: "glio", blocksLaunch: true },
  snapchat_ad_account: { waitingOn: "glio", blocksLaunch: true },
  snapchat_profile: { waitingOn: "client", blocksLaunch: false },
  snapchat_events: { waitingOn: "glio", blocksLaunch: true },
  glio_connected: { waitingOn: "glio", blocksLaunch: true },
  handover: { waitingOn: "ads_team", blocksLaunch: true },
};

const PLATFORMS = [
  "tiktok_ad_account", "tiktok_account_link", "tiktok_events",
  "meta_ad_account", "meta_page", "meta_events",
  "snapchat_ad_account", "snapchat_profile", "snapchat_events",
];

/** The rows of each template, in order. Zid/Salla use their native tracking apps (one sender per destination). */
export const TEMPLATE_ITEMS: Record<OnboardingTemplate, string[]> = {
  zid: ["ga4", "google_ads", "google_ads_billing", "zid_tracking", "search_console", "merchant_center", "business_profile", ...PLATFORMS, "glio_connected", "handover"],
  salla: ["ga4", "google_ads", "google_ads_billing", "salla_tracking", "search_console", "merchant_center", "business_profile", ...PLATFORMS, "glio_connected", "handover"],
  custom: ["ga4", "google_ads", "google_ads_billing", "gtm", "search_console", "merchant_center", "business_profile", ...PLATFORMS, "glio_connected", "handover"],
  app: ["mmp", "firebase", "ga4", "google_ads", "google_ads_billing", "business_profile", ...PLATFORMS, "glio_connected", "handover"],
};

/** Ad platform in GLIO → its "ad account" row and its "events" row. */
const AD_ROWS: Record<string, { account: string; events: string | null }> = {
  tiktok: { account: "tiktok_ad_account", events: "tiktok_events" },
  snapchat: { account: "snapchat_ad_account", events: "snapchat_events" },
  meta: { account: "meta_ad_account", events: "meta_events" },
  google_ads: { account: "google_ads", events: null },
};

const RANK: Record<ItemStatus, number> = { not_started: 0, configured: 1, verified: 2, blocked: -1, out_of_scope: -1 };

/** Start (or restart) a client's checklist from a template. Existing rows keep what people entered. */
export async function startOnboarding(
  db: SqlExecutor,
  args: { workspaceId: string; clientId: string; template: OnboardingTemplate; storeUrl: string | null; userId: string },
): Promise<void> {
  if (!TEMPLATES.includes(args.template)) throw Object.assign(new Error("Unknown template"), { code: "ONBOARDING_BAD_TEMPLATE" });
  const url = normaliseStoreUrl(args.storeUrl);
  await db.transaction(async (q) => {
    await q(
      `insert into public.client_onboarding (client_id, workspace_id, template, store_url, started_by)
       values ($1, $2, $3, $4, $5)
       on conflict (client_id) do update set template = excluded.template, store_url = excluded.store_url, completed_at = null`,
      [args.clientId, args.workspaceId, args.template, url, args.userId],
    );
    const keys = TEMPLATE_ITEMS[args.template];
    for (const [i, key] of keys.entries()) {
      const def = ITEMS[key]!;
      await q(
        `insert into public.onboarding_items (workspace_id, client_id, item_key, position, waiting_on, blocks_launch, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (client_id, item_key) do update set position = excluded.position`,
        [args.workspaceId, args.clientId, key, i, def.waitingOn, def.blocksLaunch, args.userId],
      );
    }
    await q(
      `insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, entity_type, entity_id, metadata)
       values ($1, 'user', $2, 'onboarding.started', 'client', $3, $4)`,
      [args.workspaceId, args.userId, args.clientId, JSON.stringify({ template: args.template })],
    );
  });
}

/** "https://store.example" only: https, no credentials, no spaces; trailing slash kept as given. */
export function normaliseStoreUrl(input: string | null): string | null {
  const v = (input ?? "").trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
  } catch {
    throw Object.assign(new Error("Not a website address"), { code: "ONBOARDING_BAD_URL" });
  }
  if (u.protocol === "http:") u.protocol = "https:";
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".") || u.toString().length > 500) {
    throw Object.assign(new Error("Not a website address"), { code: "ONBOARDING_BAD_URL" });
  }
  return u.toString();
}

/** What a website's HTML shows is installed (ids only). */
export interface TagScan {
  platform: "zid" | "salla" | "other";
  gtm: string[];
  ga4: string[];
  googleAds: string[];
  tiktok: boolean;
  meta: boolean;
  snapchat: boolean;
}

/** Read tag ids from a page's HTML. Pure: no network. */
export function detectTags(html: string): TagScan {
  const uniq = (re: RegExp) => [...new Set([...html.matchAll(re)].map((m) => m[1]!))].slice(0, 5);
  return {
    platform: /cdn\.salla\.(sa|network)|salla\.sa\//i.test(html) ? "salla" : /zid\.store|\.zid\.sa|zidcdn|media\.zid\./i.test(html) ? "zid" : "other",
    gtm: uniq(/\b(GTM-[A-Z0-9]{4,10})\b/g),
    ga4: uniq(/\b(G-[A-Z0-9]{6,12})\b/g),
    googleAds: uniq(/\b(AW-\d{6,12})\b/g),
    tiktok: /analytics\.tiktok\.com|\bttq\.(load|page|track)\b/.test(html),
    meta: /connect\.facebook\.net\/[^"']*fbevents\.js|\bfbq\(\s*['"]init/.test(html),
    snapchat: /sc-static\.net\/scevent|\bsnaptr\(\s*['"]init/.test(html),
  };
}

interface Proposal { key: string; status: "configured" | "verified"; evidence: string }

/** Proposals from a website scan: tags found are "configured" (installed, not yet proven by data). */
export function proposalsFromScan(scan: TagScan, host: string): Proposal[] {
  const out: Proposal[] = [];
  const on = `on ${host}`;
  if (scan.ga4.length) out.push({ key: "ga4", status: "configured", evidence: `Google tag ${scan.ga4.join(", ")} found ${on}` });
  if (scan.gtm.length) out.push({ key: "gtm", status: "configured", evidence: `Tag Manager ${scan.gtm.join(", ")} found ${on}` });
  if (scan.tiktok) out.push({ key: "tiktok_events", status: "configured", evidence: `TikTok pixel found ${on}` });
  if (scan.meta) out.push({ key: "meta_events", status: "configured", evidence: `Meta pixel found ${on}` });
  if (scan.snapchat) out.push({ key: "snapchat_events", status: "configured", evidence: `Snap pixel found ${on}` });
  const any = scan.ga4.length > 0 || scan.tiktok || scan.meta || scan.snapchat;
  if (any && scan.platform === "zid") out.push({ key: "zid_tracking", status: "configured", evidence: `Zid store with tracking tags ${on}` });
  if (any && scan.platform === "salla") out.push({ key: "salla_tracking", status: "configured", evidence: `Salla store with tracking tags ${on}` });
  return out;
}

/**
 * Proposals from what GLIO already holds: a connected, active ad account in SAR on Riyadh time that
 * spent in the last 30 days verifies that platform's ad account row; purchases the platform credited
 * itself in those 30 days verify its events row; every connected platform row → "connected to GLIO".
 */
export async function proposalsFromData(db: SqlExecutor, clientId: string, today: string): Promise<Proposal[]> {
  const accounts = await db.query(
    `select a.platform, a.name, a.external_id, a.currency, a.timezone,
            coalesce(sum(m.spend_minor), 0)::text as spend,
            coalesce(sum(m.conversions), 0)::text as conv,
            coalesce(sum(m.purchase_value_minor), 0)::text as value
     from public.ad_accounts a
     left join public.metric_daily m on m.ad_account_id = a.id and m.level = 'campaign'
       and m.date between ($2::date - 30) and ($2::date - 1)
     where a.client_id = $1 and a.status = 'active' and a.external_id <> $3
     group by a.id order by a.created_at`,
    [clientId, today, DEMO_EXTERNAL_ID],
  );
  const out: Proposal[] = [];
  const connected = new Set<string>();
  for (const a of accounts) {
    const rows = AD_ROWS[a.platform as string];
    if (!rows) continue;
    connected.add(rows.account);
    const cur = (a.currency as string | null) ?? null;
    const label = `${a.name ?? a.external_id} (${a.external_id})`;
    const spend = BigInt(a.spend as string);
    const money = (v: bigint) => (cur ? `${cur} ${minorToDecimalString(v, cur)}` : String(v));
    const issues = [cur !== "SAR" ? `currency ${cur ?? "unknown"}` : null, a.timezone !== "Asia/Riyadh" ? `time zone ${a.timezone ?? "unknown"}` : null]
      .filter(Boolean);
    if (issues.length) {
      out.push({ key: rows.account, status: "configured", evidence: `Connected to GLIO: ${label}; check ${issues.join(" and ")}` });
    } else if (spend > 0n) {
      out.push({ key: rows.account, status: "verified", evidence: `Connected to GLIO: ${label}, SAR, Riyadh time, spent ${money(spend)} in 30 days` });
    } else {
      out.push({ key: rows.account, status: "configured", evidence: `Connected to GLIO: ${label}, SAR, Riyadh time; no spend in 30 days yet` });
    }
    const value = BigInt(a.value as string);
    if (rows.events && (value > 0n || Number(a.conv) > 0)) {
      out.push({ key: rows.events, status: "verified", evidence: `${platformName(a.platform as string)} credited ${Number(a.conv)} purchases worth ${money(value)} in 30 days` });
    }
  }
  if (connected.size > 0) {
    out.push({ key: "glio_connected", status: "configured", evidence: `Connected in GLIO: ${[...connected].map((k) => k.replace("_ad_account", "")).join(", ")}` });
  }
  return out;
}

function platformName(p: string): string {
  return ({ tiktok: "TikTok", snapchat: "Snapchat", meta: "Meta", google_ads: "Google Ads" } as Record<string, string>)[p] ?? p;
}

/**
 * Apply proposals: a row moves only UP (not started → configured → verified), never from blocked /
 * out of scope, and never over a status someone set by hand at the same or a higher level. A row that
 * an earlier automatic check set gets its evidence refreshed. "Connected to GLIO" becomes verified
 * once every ad-account row on the checklist (not out of scope) is verified.
 */
export async function applyProposals(db: SqlExecutor, clientId: string, proposals: Proposal[]): Promise<number> {
  return db.transaction(async (q) => {
    const items = await q("select item_key, status, status_source from public.onboarding_items where client_id = $1 for update", [clientId]);
    const byKey = new Map(items.map((i) => [i.item_key as string, i]));
    const accountRows = Object.values(AD_ROWS).map((r) => r.account).filter((k) => byKey.has(k) && byKey.get(k)!.status !== "out_of_scope");
    const verifiedAccounts = new Set(proposals.filter((p) => p.status === "verified").map((p) => p.key));
    const allConnected = accountRows.length > 0 && accountRows.every((k) => verifiedAccounts.has(k) || byKey.get(k)!.status === "verified");
    const list = proposals.map((p) => (p.key === "glio_connected" && allConnected ? { ...p, status: "verified" as const } : p));
    let changed = 0;
    for (const p of list) {
      const cur = byKey.get(p.key);
      if (!cur) continue;
      const status = cur.status as ItemStatus;
      if (status === "blocked" || status === "out_of_scope") continue;
      const raise = RANK[p.status] > RANK[status];
      const refresh = !raise && cur.status_source === "auto" && RANK[p.status] === RANK[status];
      if (!raise && !refresh) continue;
      await q(
        `update public.onboarding_items set status = $3, status_source = 'auto', evidence = $4, updated_by = null, updated_at = now()
         where client_id = $1 and item_key = $2`,
        [clientId, p.key, p.status, p.evidence.slice(0, 500)],
      );
      changed += 1;
    }
    return changed;
  });
}
