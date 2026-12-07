import { todayIn } from "@glio/core";
import { type SqlExecutor, type TagScan, applyProposals, detectTags, proposalsFromData, proposalsFromScan } from "@glio/sync";
import { ScanError, fetchStorePage } from "./site-scan";
import { type Cell, type CellStyle, type Sheet, buildXlsx } from "./xlsx";

/** One checklist row as the pages use it. */
export interface OnboardingItem {
  item_key: string;
  position: number;
  status: "not_started" | "configured" | "verified" | "blocked" | "out_of_scope";
  waiting_on: "glio" | "client" | "developer" | "ads_team";
  blocks_launch: boolean;
  reference: string | null;
  note: string | null;
  evidence: string | null;
  status_source: "manual" | "auto";
  updated_at: string;
}

export interface OnboardingSummary {
  total: number;
  verified: number;
  open: number;
  blockingLaunch: number;
  waiting: Record<OnboardingItem["waiting_on"], number>;
}

/** Counts for the client page card and the workspace tiles. Out of scope rows don't count. */
export function summarize(items: Array<Pick<OnboardingItem, "status" | "waiting_on" | "blocks_launch">>): OnboardingSummary {
  const inScope = items.filter((i) => i.status !== "out_of_scope");
  const open = inScope.filter((i) => i.status !== "verified");
  const waiting = { glio: 0, client: 0, developer: 0, ads_team: 0 };
  for (const i of open) waiting[i.waiting_on] += 1;
  return {
    total: inScope.length,
    verified: inScope.length - open.length,
    open: open.length,
    blockingLaunch: open.filter((i) => i.blocks_launch).length,
    waiting,
  };
}

/**
 * SERVER ONLY. Run the automatic checks for one client: the store page scan (when a store address is
 * set) and what GLIO's own data proves. Rows only move up (see applyProposals). A scan that fails is
 * recorded with its reason and doesn't stop the data checks.
 */
export async function runOnboardingChecks(
  db: SqlExecutor, clientId: string, opts: { scan: boolean; fetchPage?: typeof fetchStorePage } = { scan: true },
): Promise<{ changed: number; scanError: string | null }> {
  const [ob] = await db.query("select store_url from public.client_onboarding where client_id = $1", [clientId]);
  if (!ob) return { changed: 0, scanError: null };
  const proposals = await proposalsFromData(db, clientId, todayIn("Asia/Riyadh"));
  let scanError: string | null = null;
  if (opts.scan && ob.store_url) {
    let scan: (TagScan & { host: string }) | null = null;
    try {
      const page = await (opts.fetchPage ?? fetchStorePage)(ob.store_url as string);
      scan = { ...detectTags(page.html), host: page.host };
      proposals.push(...proposalsFromScan(scan, page.host));
    } catch (err) {
      scanError = err instanceof ScanError ? err.code : "SCAN_FAILED";
    }
    await db.query(
      "update public.client_onboarding set last_scan_at = now(), last_scan = $2 where client_id = $1",
      [clientId, JSON.stringify(scan ?? { error: scanError })],
    );
  }
  const changed = await applyProposals(db, clientId, proposals);
  return { changed, scanError };
}

/** A CSV field: quoted, quotes doubled, and a leading = + - @ neutralised so spreadsheets don't run it as a formula. */
function csvField(v: string | number | boolean | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** The handover sheet (UTF-8 with BOM so Excel shows Arabic), one row per checklist item. */
export function onboardingCsv(args: {
  clientName: string; template: string; storeUrl: string | null;
  items: OnboardingItem[]; label: (key: string) => string; statusLabel: (s: string) => string; waitingLabel: (w: string) => string;
}): string {
  const head = ["Client", "Item", "Status", "Waiting on", "Blocks launch", "Account / container ID", "Note", "Checked automatically", "Updated"];
  const rows = args.items.map((i) => [
    args.clientName, args.label(i.item_key), args.statusLabel(i.status), args.waitingLabel(i.waiting_on), i.blocks_launch ? "Yes" : "No",
    i.reference, i.note, i.evidence, i.updated_at.slice(0, 16).replace("T", " "),
  ]);
  const meta = [["Template", args.template], ["Store", args.storeUrl ?? ""]];
  return "﻿" + [...meta, [], head, ...rows].map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
}

/** An ad account or store connected to the client, for the handover's Accounts sheet. */
export interface HandoverAccount {
  platform: string;
  name: string | null;
  externalId: string;
  currency: string | null;
  status: string;
}

const PLATFORM_NAMES: Record<string, string> = {
  tiktok: "TikTok", snapchat: "Snapchat", meta: "Meta", google_ads: "Google Ads", google_business_profile: "Google Business Profile",
  zid: "Zid", salla: "Salla",
};
const STATUS_STYLE: Partial<Record<OnboardingItem["status"], CellStyle>> = { verified: "good", configured: "info", blocked: "bad", out_of_scope: "muted" };
const ACCOUNT_STYLE: Record<string, CellStyle> = { active: "good", pending: "info", error: "bad", needs_reauth: "bad", disconnected: "muted" };

/**
 * The handover workbook (ADR-057): a Checklist sheet (the CSV's rows, coloured by status) and an Accounts sheet listing what
 * GLIO knows about the client's accounts: the connected ad accounts and store, and every ID entered in the checklist.
 * Labels come from the caller in the user's language; Arabic sheets run right to left. Cells are always text.
 */
export function onboardingXlsx(args: {
  clientName: string; template: string; storeUrl: string | null; exportedAt: string; rtl: boolean;
  items: OnboardingItem[]; accounts: HandoverAccount[]; stores: HandoverAccount[];
  t: (key: string) => string; label: (key: string) => string; statusLabel: (s: string) => string; waitingLabel: (w: string) => string;
}): Buffer {
  const { t } = args;
  const h = (v: string): Cell => ({ v, s: "header" });
  const l = (v: string): Cell => ({ v, s: "label" });
  const stamp = (iso: string) => iso.slice(0, 16).replace("T", " ");

  const checklist: Sheet = {
    name: t("xlsSheetChecklist"),
    rtl: args.rtl,
    widths: [34, 14, 14, 12, 26, 36, 40, 17],
    freezeBelowRow: 7,
    merges: ["B1:H1", "B2:H2", "B3:H3", "B4:H4"],
    landscape: true,
    rows: [
      [l(t("xlsClient")), args.clientName],
      [l(t("xlsTemplate")), args.template],
      [l(t("xlsStore")), args.storeUrl ?? ""],
      [l(t("xlsExported")), `${stamp(args.exportedAt)} UTC`],
      [],
      [h(t("onbItem")), h(t("onbStatus")), h(t("onbWaitingOn")), h(t("onbBlocksLaunch")), h(t("onbReference")), h(t("onbNote")),
        h(t("xlsChecked")), h(t("xlsUpdated"))],
      ...args.items.map((i): Cell[] => [
        args.label(i.item_key),
        { v: args.statusLabel(i.status), s: STATUS_STYLE[i.status] ?? "plain" },
        args.waitingLabel(i.waiting_on),
        i.blocks_launch ? t("xlsYes") : t("xlsNo"),
        i.reference ?? "", i.note ?? "", i.evidence ?? "", `${stamp(i.updated_at)} UTC`,
      ]),
    ],
  };

  const connected = (a: HandoverAccount): Cell[] => [
    PLATFORM_NAMES[a.platform] ?? a.platform, a.name ?? "", a.externalId, a.currency ?? "",
    { v: t(`xlsAcc_${a.status}`) || a.status, s: ACCOUNT_STYLE[a.status] ?? "plain" }, t("xlsSrcConnected"),
  ];
  const entered = args.items.filter((i) => i.reference?.trim()).map((i): Cell[] => [
    args.label(i.item_key), "", i.reference!.trim(), "", { v: args.statusLabel(i.status), s: STATUS_STYLE[i.status] ?? "plain" }, t("xlsSrcChecklist"),
  ]);
  const body = [...args.accounts.map(connected), ...args.stores.map(connected), ...entered];
  const accounts: Sheet = {
    name: t("xlsSheetAccounts"),
    rtl: args.rtl,
    widths: [30, 28, 26, 10, 18, 22],
    freezeBelowRow: 2,
    landscape: true,
    rows: [
      [h(t("xlsPlatform")), h(t("xlsName")), h(t("xlsAccountId")), h(t("xlsCurrency")), h(t("xlsStatusGlio")), h(t("xlsSource"))],
      ...(body.length ? body : [[{ v: t("xlsNoAccounts"), s: "muted" } as Cell]]),
    ],
  };
  return buildXlsx([checklist, accounts]);
}

/** Fill {placeholders} in a message template; unknown or empty values become "____" to fill in by hand. */
export function fillMessage(template: string, values: Record<string, string | null | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => (values[k] && values[k]!.trim() ? values[k]!.trim() : "____"));
}
