import { type NextRequest, NextResponse } from "next/server";
import { clientAccess } from "@/lib/authz";
import { getDict } from "@/lib/i18n";
import { type OnboardingItem, onboardingCsv } from "@/lib/onboarding";

/** The handover sheet as CSV (GLIO team only, read under the user's RLS). Opens in Excel and Google Sheets. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ ws: string; client: string }> }) {
  const { ws, client } = await params;
  const access = await clientAccess(ws, client);
  if (!access.client || !access.canGenerate) return new NextResponse("Not found", { status: 404 });
  const { t } = await getDict();
  const tt = t as Record<string, string>;
  const [{ data: ob }, { data: rows }] = await Promise.all([
    access.supabase.from("client_onboarding").select("template, store_url").eq("client_id", client).maybeSingle(),
    access.supabase.from("onboarding_items")
      .select("item_key, position, status, waiting_on, blocks_launch, reference, note, evidence, status_source, updated_at")
      .eq("client_id", client).order("position"),
  ]);
  if (!ob) return new NextResponse("Not found", { status: 404 });
  const csv = onboardingCsv({
    clientName: access.client.name, template: tt[`onbTemplate_${ob.template}`] ?? ob.template, storeUrl: ob.store_url,
    items: (rows ?? []) as OnboardingItem[],
    label: (k) => tt[`onb_${k}`] ?? k, statusLabel: (s) => tt[`onbStatus_${s}`] ?? s, waitingLabel: (w) => tt[`onbWaiting_${w}`] ?? w,
  });
  const safeName = access.client.name.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 60) || "client";
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="glio-onboarding.csv"; filename*=UTF-8''${encodeURIComponent(`glio-onboarding-${safeName}.csv`)}`,
      "Cache-Control": "no-store",
    },
  });
}
