import { workspacePlan } from "@glio/sync";
import { getDict } from "@/lib/i18n";
import { serverDb } from "@/lib/server-db";
import { requireUser } from "@/lib/supabase/server";

/**
 * A workspace paid for through the Zid App Market (ADR-079) whose plan has ended, was refunded or whose app
 * was removed is paused: its pages ask to renew in Zid instead (the scheduled jobs skip it too). Nothing is
 * deleted; renewing or reinstalling brings it back. Workspaces billed directly are never paused here.
 * Membership is read under RLS first, so the plan is only looked up for the workspace's own members.
 */
export default async function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  const { supabase } = await requireUser();
  const { data: billing } = await supabase.from("workspace_billing").select("workspace_id").eq("workspace_id", ws).maybeSingle();
  if (!billing) return children;
  const plan = await workspacePlan(serverDb(), ws).catch(() => null);
  if (!plan || plan.access !== "ended") return children;
  const { t } = await getDict();
  return (
    <div className="page">
      <section className="card stack">
        <h1>{t.planEndedTitle}</h1>
        <p>{t.planEndedBody}</p>
        <ol className="stack">
          <li>{t.planEndedStep1}</li>
          <li>{t.planEndedStep2}</li>
        </ol>
        <p className="muted">{t.planEndedKept}</p>
        <p><a href="mailto:info@glioagency.org">{t.supportContact}</a> · <a href="/app">{t.navHome}</a></p>
      </section>
    </div>
  );
}
