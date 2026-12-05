import { todayIn } from "@glio/core";
import { type SqlExecutor, type TagScan, applyProposals, detectTags, proposalsFromData, proposalsFromScan } from "@glio/sync";
import { ScanError, fetchStorePage } from "./site-scan";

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

/** Fill {placeholders} in a message template; unknown or empty values become "____" to fill in by hand. */
export function fillMessage(template: string, values: Record<string, string | null | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => (values[k] && values[k]!.trim() ? values[k]!.trim() : "____"));
}
