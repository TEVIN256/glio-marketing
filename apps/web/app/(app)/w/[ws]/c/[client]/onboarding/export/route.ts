import { type NextRequest, NextResponse } from "next/server";
import { clientAccess } from "@/lib/authz";
import { getDict } from "@/lib/i18n";
import { type HandoverAccount, type OnboardingItem, onboardingCsv, onboardingXlsx } from "@/lib/onboarding";

/**
 * The handover file (GLIO team only, read under the user's RLS). `?format=xlsx` gives the Excel workbook with the checklist
 * and the client's accounts (ADR-057); otherwise the CSV of the checklist.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ ws: string; client: string }> }) {
  const { ws, client } = await params;
  const access = await clientAccess(ws, client);
  if (!access.client || !access.canGenerate) return new NextResponse("Not found", { status: 404 });
  const xlsx = request.nextUrl.searchParams.get("format") === "xlsx";
  const { lang, t } = await getDict();
  const tt = t as Record<string, string>;
  const [{ data: ob }, { data: rows }, { data: ads }, { data: stores }] = await Promise.all([
    access.supabase.from("client_onboarding").select("template, store_url").eq("client_id", client).maybeSingle(),
    access.supabase.from("onboarding_items")
      .select("item_key, position, status, waiting_on, blocks_launch, reference, note, evidence, status_source, updated_at")
      .eq("client_id", client).order("position"),
    xlsx
      ? access.supabase.from("ad_accounts").select("platform, name, external_id, currency, status").eq("client_id", client).order("platform").order("name")
      : Promise.resolve({ data: [] }),
    xlsx
      ? access.supabase.from("store_connections").select("platform, name, external_store_id, currency, status").eq("client_id", client).order("platform")
      : Promise.resolve({ data: [] }),
  ]);
  if (!ob) return new NextResponse("Not found", { status: 404 });
  const common = {
    clientName: access.client.name, template: tt[`onbTemplate_${ob.template}`] ?? ob.template, storeUrl: ob.store_url,
    items: (rows ?? []) as OnboardingItem[],
    label: (k: string) => tt[`onb_${k}`] ?? k, statusLabel: (s: string) => tt[`onbStatus_${s}`] ?? s, waitingLabel: (w: string) => tt[`onbWaiting_${w}`] ?? w,
  };
  const safeName = access.client.name.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 60) || "client";
  const disposition = (ext: string) =>
    `attachment; filename="glio-onboarding.${ext}"; filename*=UTF-8''${encodeURIComponent(`glio-onboarding-${safeName}.${ext}`)}`;

  if (xlsx) {
    type Row = { platform: string; name: string | null; currency: string | null; status: string };
    const body = onboardingXlsx({
      ...common, exportedAt: new Date().toISOString(), rtl: lang === "ar", t: (k) => tt[k] ?? "",
      accounts: ((ads ?? []) as Array<Row & { external_id: string }>).map((a): HandoverAccount => ({ ...a, externalId: a.external_id })),
      stores: ((stores ?? []) as Array<Row & { external_store_id: string }>).map((s): HandoverAccount => ({ ...s, externalId: s.external_store_id })),
    });
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": disposition("xlsx"),
        "Cache-Control": "no-store",
      },
    });
  }
  return new NextResponse(onboardingCsv(common), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": disposition("csv"), "Cache-Control": "no-store" },
  });
}
