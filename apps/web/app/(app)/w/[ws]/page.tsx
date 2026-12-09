import { notFound, redirect } from "next/navigation";
import { DEMO_EXTERNAL_ID } from "@glio/connectors";
import { addDays, todayIn } from "@glio/core";
import { type AlertLike, currentAlerts } from "@/lib/alerts";
import { PageHeader } from "@/components/app/PageHeader";
import { getDict } from "@/lib/i18n";
import { summarize as summarizeOnboarding } from "@/lib/onboarding";
import { requireUser } from "@/lib/supabase/server";

async function addClient(formData: FormData) {
  "use server";
  const { supabase } = await requireUser();
  const ws = String(formData.get("ws"));
  const name = String(formData.get("name") ?? "").trim();
  if (!name) redirect(`/w/${ws}`);
  // RLS allows this only for the workspace's owners and managers.
  const { data, error } = await supabase.from("clients").insert({ workspace_id: ws, name }).select("id").single();
  if (error || !data) redirect(`/w/${ws}?e=forbidden`);
  redirect(`/w/${ws}/c/${data.id}`);
}

export default async function WorkspacePage({
  params, searchParams,
}: { params: Promise<{ ws: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws } = await params;
  const q = await searchParams;
  const { t } = await getDict();
  const { supabase } = await requireUser();

  const { data: workspace } = await supabase.from("workspaces").select("id, name, kind").eq("id", ws).maybeSingle();
  if (!workspace) notFound();
  const [{ data: clients }, { data: accounts }, { data: snapshots }, { data: onboardings }, { data: onbItems }, { data: alertRows }, { data: alertSettings }] = await Promise.all([
    supabase.from("clients").select("id, name").eq("workspace_id", ws).order("created_at"),
    supabase.from("ad_accounts").select("client_id, external_id, status").eq("workspace_id", ws).eq("platform", "tiktok"),
    supabase.from("report_snapshots").select("client_id, date_from, date_to, created_at").eq("workspace_id", ws).order("created_at", { ascending: false }).limit(200),
    // Onboarding progress (ADR-049); RLS returns nothing to client viewers.
    supabase.from("client_onboarding").select("client_id, completed_at").eq("workspace_id", ws).is("completed_at", null),
    supabase.from("onboarding_items").select("client_id, status, waiting_on, blocks_launch").eq("workspace_id", ws),
    // Daily alerts (ADR-063) from the last few days; RLS returns nothing to client viewers.
    supabase.from("client_alerts").select("client_id, ad_account_id, store_connection_id, kind, date, details").eq("workspace_id", ws).gte("date", addDays(todayIn("Asia/Riyadh"), -3)),
    supabase.from("client_alert_settings").select("client_id, disabled_kinds").eq("workspace_id", ws),
  ]);
  // Only what the latest check still found, minus kinds a client switched off (ADR-067).
  const disabled = new Map((alertSettings ?? []).map((s) => [s.client_id as string, (s.disabled_kinds ?? []) as string[]]));
  const alerts = currentAlerts((alertRows ?? []) as Array<AlertLike & { client_id: string; ad_account_id: string | null; store_connection_id: string | null }>,
    { disabledKinds: (c) => (c ? disabled.get(c) ?? [] : []) });
  const openOnboarding = new Set((onboardings ?? []).map((o) => o.client_id as string));

  // A business has exactly one client (itself): go straight to its dashboard.
  if (workspace.kind === "business" && clients?.length === 1) redirect(`/w/${ws}/c/${clients[0]!.id}`);

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ href: "/app", label: t.workspaces }]}
        title={workspace.name}
        subtitle={t.clientsSub}
      />
      {q.e === "forbidden" && <p className="notice error" role="alert">{t.notAllowed}</p>}
      {q.joined && <p className="notice" role="status">{t.joinedNotice}</p>}
      {q.deleted && <p className="notice" role="status">{t.clientDeletedNotice}</p>}

      <div className="tile-grid">
        {(clients ?? []).map((c) => {
          const n = (accounts ?? []).filter((a) => a.client_id === c.id && a.external_id !== DEMO_EXTERNAL_ID).length;
          const last = (snapshots ?? []).find((s) => s.client_id === c.id);
          return (
            <a key={c.id} className="tile" href={`/w/${ws}/c/${c.id}`}>
              <span className="tile-avatar" aria-hidden="true">{c.name.trim().charAt(0).toUpperCase()}</span>
              <span className="tile-title">{c.name}</span>
              <span className="tile-meta">{t.accountsCount.replace("{n}", String(n))}</span>
              <span className="tile-meta">
                {t.lastReport}: {last ? <span className="num">{last.date_from} → {last.date_to}</span> : t.noReportYet}
              </span>
              {alerts.some((a) => a.client_id === c.id) && (
                <span className="tile-meta">
                  <span className="badge drift">{t.alertsTitle}: {alerts.filter((a) => a.client_id === c.id).length}</span>
                </span>
              )}
              {openOnboarding.has(c.id) && (() => {
                const s = summarizeOnboarding((onbItems ?? []).filter((i) => i.client_id === c.id) as Parameters<typeof summarizeOnboarding>[0]);
                return (
                  <span className="tile-meta">
                    <span className={`badge ${s.blockingLaunch ? "drift" : "ok"}`}>{t.onbCardTitle}: {t.onbProgress.replace("{v}", String(s.verified)).replace("{t}", String(s.total))}</span>
                    {s.blockingLaunch > 0 && <> · {t.onbBlocking.replace("{n}", String(s.blockingLaunch))}</>}
                  </span>
                );
              })()}
              <span className="tile-cta">{t.openDashboard} <span aria-hidden="true" className="flip">→</span></span>
            </a>
          );
        })}

        {workspace.kind === "agency" && (
          <form className="tile tile-form" action={addClient}>
            <input type="hidden" name="ws" value={ws} />
            <span className="tile-avatar add" aria-hidden="true">+</span>
            <label htmlFor="client-name" className="tile-title">{t.addClient}</label>
            <input id="client-name" name="name" required maxLength={200} placeholder={t.clientName} />
            <button type="submit">{t.add}</button>
          </form>
        )}
      </div>
      {(!clients || clients.length === 0) && workspace.kind !== "agency" && <p className="muted">{t.noClients}</p>}
    </div>
  );
}
