import { connectSalla } from "@/app/(app)/w/[ws]/c/[client]/actions";
import { getDict } from "@/lib/i18n";
import { requireUser } from "@/lib/supabase/server";

/**
 * Where the Salla callback sends someone who arrives without pressing "Connect Salla store" in GLIO
 * (e.g. after installing the app from the Salla Partners dashboard or the store): GLIO doesn't know
 * which client the store belongs to, so the person chooses; the button starts the normal read-only
 * connection (state cookie, Salla's permission page, callback). Only clients the person may manage
 * are offered; connectSalla checks that again. (ADR-073)
 */
export default async function SallaStart() {
  const { supabase, user } = await requireUser();
  const { t } = await getDict();
  const { data: roles } = await supabase.from("memberships").select("workspace_id, role").eq("user_id", user.id).in("role", ["owner", "manager"]);
  const wsIds = (roles ?? []).map((r) => r.workspace_id as string);
  const { data: clients } = wsIds.length
    ? await supabase.from("clients").select("id, name, workspace_id").in("workspace_id", wsIds).order("name")
    : { data: [] as Array<{ id: string; name: string; workspace_id: string }> };

  return (
    <div className="page">
      <section className="card stack">
        <h1>{t.sallaStartTitle}</h1>
        <p className="muted">{t.sallaStartHint}</p>
        {(clients ?? []).length === 0 ? (
          <p className="notice">{t.zidStartNoClients}</p>
        ) : (
          <ul className="list">
            {(clients ?? []).map((c) => (
              <li key={c.id} className="account-row">
                <span className="campaign-name">{c.name}</span>
                <form action={connectSalla}>
                  <input type="hidden" name="ws" value={c.workspace_id} />
                  <input type="hidden" name="client" value={c.id} />
                  <button type="submit" className="secondary">{t.sallaConnect}</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <p><a href="/app">{t.navHome}</a></p>
      </section>
    </div>
  );
}
