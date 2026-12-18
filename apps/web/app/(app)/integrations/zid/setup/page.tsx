import { cookies } from "next/headers";
import { findPendingZidInstall } from "@glio/sync";
import { hintFor } from "@/lib/errors";
import { getDict } from "@/lib/i18n";
import { ZID_INSTALL_KEY_COOKIE } from "@/lib/oauth-state";
import { serverDb } from "@/lib/server-db";
import { requireUser, supabaseAsUser } from "@/lib/supabase/server";
import { connectZidInstallToClient, createWorkspaceFromZid, signOutToZidSetup } from "./actions";

// Finishing runs the store's first sync (up to ~40 s) before the redirect.
export const maxDuration = 60;

const SETUP = "/integrations/zid/setup";

/**
 * After Activate in the Zid App Market and Zid's permission page (ADR-079). The store is already verified
 * (OAuth done, tokens in Vault); this page finishes the GLIO side, keeping the store throughout:
 * "Connected — setup required" until the merchant has a GLIO account and has chosen where the store goes.
 *  - Not signed in: create a GLIO account (allowed for this install) or sign in; both come back here.
 *  - Signed in: create their own workspace for the store (paid through Zid), or, for someone who already
 *    manages clients, connect it to one of them, named explicitly. Never chosen by matching emails.
 */
export default async function ZidSetup({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { lang, t } = await getDict();
  const q = await searchParams;
  const { data: auth } = await (await supabaseAsUser()).auth.getUser();
  // Signed in: the usual checks (two-step sign-in where required).
  const signedIn = auth.user ? await requireUser() : null;
  const error = q.e ? <p className="notice error" role="alert">{hintFor(q.e, lang) ?? `${t.zidSetupFailed} (${q.e})`}</p> : null;

  if (q.st === "reconnected") {
    return (
      <Shell title={t.zidSetupReconnectedTitle}>
        <p>{t.zidSetupReconnected}</p>
        <p>{signedIn
          ? <a className="button" href="/app">{t.zidSetupOpen}</a>
          : <a className="button" href="/login?next=%2Fapp">{t.signIn}</a>}</p>
      </Shell>
    );
  }

  const key = (await cookies()).get(ZID_INSTALL_KEY_COOKIE)?.value ?? null;
  const pending = await findPendingZidInstall(serverDb(), { key, userId: signedIn?.user.id ?? null }).catch(() => null);
  if (!pending) {
    // Already finished (e.g. this page reloaded in another tab after "Create the workspace"): point to
    // the workspace paid through Zid that this person belongs to, instead of "no open installation".
    const { data: billed } = signedIn
      ? await signedIn.supabase.from("workspace_billing").select("workspace_id, workspaces(name)").eq("source", "zid").limit(1)
      : { data: null };
    const done = billed?.[0] as { workspace_id: string; workspaces: { name: string } | { name: string }[] | null } | undefined;
    if (done && !error) {
      const w = Array.isArray(done.workspaces) ? done.workspaces[0] : done.workspaces;
      return (
        <Shell title={t.zidSetupDoneTitle}>
          <p>{t.zidSetupDone.replace("{workspace}", w?.name ?? "GLIO")}</p>
          <p><a className="button" href={`/w/${done.workspace_id}`}>{t.zidSetupOpen}</a></p>
        </Shell>
      );
    }
    return (
      <Shell title={t.zidSetupTitle}>
        {error}
        <p>{t.zidSetupNone}</p>
        <p><a href="/app">{t.navHome}</a></p>
      </Shell>
    );
  }
  const storeName = pending.storeName ?? `#${pending.storeId}`;

  if (!signedIn) {
    const next = encodeURIComponent(SETUP);
    return (
      <Shell title={t.zidSetupTitle}>
        {error}
        <p className="notice" role="status"><strong>{t.zidSetupStatus}</strong> {t.zidSetupStore.replace("{store}", storeName)}</p>
        <p>{t.zidSetupAccountWhy}</p>
        <p className="row">
          <a className="button" href={`/login?mode=signup&next=${next}`}>{t.zidSetupCreateAccount}</a>
          <a className="button secondary" href={`/login?next=${next}`}>{t.zidSetupSignIn}</a>
        </p>
      </Shell>
    );
  }

  // Clients this person may connect a store to: owner/manager, and the client has no store yet.
  const { supabase, user } = signedIn;
  const { data: roles } = await supabase.from("memberships").select("workspace_id, role").eq("user_id", user.id).in("role", ["owner", "manager"]);
  const wsIds = (roles ?? []).map((r) => r.workspace_id as string);
  const [{ data: clients }, { data: stores }, { data: workspaces }] = wsIds.length
    ? await Promise.all([
      supabase.from("clients").select("id, name, workspace_id").in("workspace_id", wsIds).order("name"),
      supabase.from("store_connections").select("client_id").in("workspace_id", wsIds),
      supabase.from("workspaces").select("id, name").in("id", wsIds),
    ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const withStore = new Set((stores ?? []).map((s) => s.client_id as string));
  const open = (clients ?? []).filter((c) => !withStore.has(c.id as string));
  const wsName = new Map((workspaces ?? []).map((w) => [w.id as string, w.name as string]));

  return (
    <Shell title={t.zidSetupTitle}>
      {error}
      <p className="notice" role="status"><strong>{t.zidSetupStatus}</strong> {t.zidSetupStore.replace("{store}", storeName)}</p>
      {pending.storeHasWorkspace ? (
        <p className="notice warn">{hintFor("ZID_STORE_HAS_WORKSPACE", lang)}</p>
      ) : (
        <form action={createWorkspaceFromZid} className="stack">
          <p>{t.zidSetupNewWorkspace.replace("{store}", storeName)}</p>
          <button type="submit">{t.zidSetupCreateWorkspace}</button>
        </form>
      )}
      {open.length > 0 && (
        <div className="stack">
          <h2>{t.zidSetupExistingTitle}</h2>
          <p className="muted">{t.zidSetupExistingHint}</p>
          <ul className="list">
            {open.map((c) => (
              <li key={c.id} className="account-row">
                <span className="campaign-name">{c.name} <span className="muted">· {wsName.get(c.workspace_id as string) ?? ""}</span></span>
                <form action={connectZidInstallToClient}>
                  <input type="hidden" name="ws" value={c.workspace_id} />
                  <input type="hidden" name="client" value={c.id} />
                  <button type="submit" className="secondary">
                    {t.zidSetupConnectTo.replace("{store}", storeName).replace("{client}", c.name as string)}
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form action={signOutToZidSetup} className="row">
        <span className="muted">{t.zidSetupSignedInAs.replace("{email}", user.email ?? "")}</span>
        <button type="submit" className="link-button">{t.zidSetupNotYou}</button>
      </form>
    </Shell>
  );
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="page">
      <section className="card stack">
        <h1>{title}</h1>
        {children}
      </section>
    </div>
  );
}
