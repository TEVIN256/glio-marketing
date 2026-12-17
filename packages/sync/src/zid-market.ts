import { createHash, randomBytes } from "node:crypto";
import type { ZidAppEvent, ZidStore, ZidTokens } from "@glio/connectors";
import { type SecretStore, newSecretRef } from "./secrets.ts";
import type { Query, SqlExecutor } from "./sql.ts";
import { connectStore, packTokens, unpackTokens } from "./store-sales.ts";

/**
 * GLIO on the Zid App Market (ADR-079, migration 0040).
 *
 *  - A merchant presses Activate in Zid; GLIO starts Zid's permission page at once (Zid's rule:
 *    nothing before OAuth). The callback exchanges the code, then either reconnects a store GLIO
 *    already knows (reinstall, or new permissions) or keeps the tokens as a PENDING install while
 *    the merchant creates a GLIO account or signs in. The browser holds a one-time key; only its
 *    SHA-256 is stored. A new account is reserved the install, so the confirmation link can be
 *    opened on another device.
 *  - Claiming creates the merchant's own workspace (paid through Zid: workspace_billing), or, for
 *    someone who already manages clients in GLIO, attaches the store to a client they choose.
 *    Never by matching email addresses.
 *  - Zid's app events keep zid_market_stores current. Uninstall drops the App Market tokens (the
 *    store is marked "needs reconnecting", its history stays). A workspace paid through Zid whose
 *    plan has ended is paused: no syncing, reports or alerts, and its pages ask to renew in Zid.
 */

export const ZID_PENDING_INSTALL_DAYS = 7;

export function newInstallKey(): string {
  return randomBytes(32).toString("base64url");
}

export function hashInstallKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export interface ZidPlanRow {
  installed: boolean;
  last_event: string;
  plan_type: string | null;
  end_date: string | Date | null;
}

/**
 * "active": GLIO works. "ended": the plan ended, was refunded or the app was removed. "unknown": no
 * event yet (Zid takes payment before Activate, so a new install is treated as active).
 * A plan past its end date by more than a day counts as ended even if the event was missed
 * (Zid sends "suspended" one day after the end of a recurring plan).
 */
export type ZidPlanAccess = "active" | "ended" | "unknown";

const ENDING_EVENTS = new Set([
  "app.market.application.uninstall",
  "app.market.subscription.suspended",
  "app.market.subscription.expired",
  "app.market.subscription.refunded",
]);

export function zidPlanAccess(row: ZidPlanRow | null | undefined, now = new Date()): ZidPlanAccess {
  if (!row) return "unknown";
  if (!row.installed || ENDING_EVENTS.has(row.last_event)) return "ended";
  if (row.end_date) {
    const end = new Date(row.end_date).getTime();
    if (Number.isFinite(end) && end + 86_400_000 < now.getTime()) return "ended";
  }
  return "active";
}

/** Record one App Market event. Safe to receive twice. Uninstall drops the App Market tokens of that store. */
export async function recordZidEvent(
  deps: { db: SqlExecutor; secrets: SecretStore },
  e: ZidAppEvent,
): Promise<{ droppedConnections: number }> {
  const subscription = e.name.startsWith("app.market.subscription.");
  const installed = e.name === "app.market.application.uninstall" ? false
    : e.name === "app.market.application.install" || e.name === "app.market.application.authorized" || subscription ? true : null;
  const out = await deps.db.transaction(async (q) => {
    await q(
      `insert into public.zid_market_stores (store_id, store_uuid, installed, plan_name, plan_type, status, end_date, last_event,
                                             uninstalled_at)
       values ($1, $2::uuid, coalesce($3, false), $4, $5, $6, $7::timestamptz, $8, case when $3 = false then now() end)
       on conflict (store_id) do update set
         store_uuid = coalesce(excluded.store_uuid, zid_market_stores.store_uuid),
         installed = coalesce($3, zid_market_stores.installed),
         -- Plan details come with subscription events; app events (install, rated, …) keep the last known plan.
         plan_name = case when $9 then excluded.plan_name else coalesce(excluded.plan_name, zid_market_stores.plan_name) end,
         plan_type = case when $9 then excluded.plan_type else coalesce(excluded.plan_type, zid_market_stores.plan_type) end,
         status = coalesce(excluded.status, zid_market_stores.status),
         end_date = case when $9 then excluded.end_date else zid_market_stores.end_date end,
         -- "rated" and "private plan requested" say nothing about access: keep the event that does.
         last_event = case when $8 in ('app.market.application.rated', 'app.market.private.plan.request')
                           then zid_market_stores.last_event else excluded.last_event end,
         last_event_at = now(),
         uninstalled_at = case when $3 = false then now() when $3 = true then null else zid_market_stores.uninstalled_at end,
         updated_at = now()`,
      [e.storeId, e.storeUuid, installed, e.planName, e.planType, e.status, e.endDate, e.name, subscription],
    );
    // Workspaces paid for through this store see the change in their activity.
    await q(
      `insert into public.audit_log (workspace_id, actor_kind, action, entity_type, entity_id, metadata)
       select workspace_id, 'system', 'billing.zid_event', 'zid_store', $1, $2 from public.workspace_billing where zid_store_id = $1`,
      [e.storeId, JSON.stringify({ event: e.name, plan_name: e.planName, plan_type: e.planType, end_date: e.endDate })],
    );
    if (e.name !== "app.market.application.uninstall") return { refs: [] as string[], connections: 0 };
    return dropMarketTokens(q, e.storeId);
  });
  for (const ref of out.refs) await deps.secrets.delete?.(ref).catch(() => {});
  return { droppedConnections: out.connections };
}

/**
 * After an uninstall Zid has revoked the tokens. Every connection of that store holding App Market
 * tokens loses them and is marked "needs reconnecting" (its sales history stays); unclaimed pending
 * installs of the store go too. Tokens of the private app (WAKE UP's) are not touched.
 * Returns the secret references to delete and how many connections lost their tokens.
 */
async function dropMarketTokens(q: Query, storeId: string): Promise<{ refs: string[]; connections: number }> {
  const rows = await q(
    `select s.id, s.workspace_id, s.client_id, c.secret_ref from public.store_connections s
     join public.store_credentials c on c.connection_id = s.id
     where s.platform = 'zid' and s.external_store_id = $1 and c.zid_app = 'market' for update of s`,
    [storeId],
  );
  for (const r of rows) {
    await q("delete from public.store_credentials where connection_id = $1", [r.id]);
    await q("update public.store_connections set status = 'needs_reauth', last_error_code = 'ZID_UNINSTALLED' where id = $1", [r.id]);
    await q(
      `insert into public.audit_log (workspace_id, actor_kind, action, entity_type, entity_id, metadata)
       values ($1::uuid, 'system', 'store.uninstalled', 'store_connection', $2::text, $3)`,
      [r.workspace_id, r.id, JSON.stringify({ platform: "zid", external_store_id: storeId, client_id: r.client_id })],
    );
  }
  const pending = await q(
    "delete from public.zid_pending_installs where store_id = $1 and claimed_at is null returning secret_ref", [storeId]);
  return { refs: [...rows.map((r) => r.secret_ref as string), ...pending.map((p) => p.secret_ref as string)], connections: rows.length };
}

/**
 * The merchant authorized GLIO again (reinstall, or re-approval after new permissions): Zid issued a
 * new token pair for a store GLIO already has. Store it on every connection of that store and mark
 * them active again. Returns how many connections were updated (0 = a store GLIO doesn't know yet).
 */
export async function reconnectZidStore(
  deps: { db: SqlExecutor; secrets: SecretStore },
  args: { store: ZidStore; tokens: ZidTokens },
): Promise<number> {
  const old: string[] = [];
  const n = await deps.db.transaction(async (q) => {
    const rows = await q(
      `select s.id, s.workspace_id, s.client_id, c.secret_ref from public.store_connections s
       left join public.store_credentials c on c.connection_id = s.id
       where s.platform = 'zid' and s.external_store_id = $1 for update of s`,
      [args.store.externalId],
    );
    for (const r of rows) {
      const ref = newSecretRef("zid");
      await deps.secrets.put(ref, packTokens(args.tokens));
      if (r.secret_ref) old.push(r.secret_ref as string);
      await q(
        `insert into public.store_credentials (connection_id, workspace_id, secret_ref, expires_at, refreshed_at, zid_app)
         values ($1, $2, $3, $4, now(), 'market')
         on conflict (connection_id) do update set secret_ref = excluded.secret_ref, expires_at = excluded.expires_at,
                                                   refreshed_at = now(), zid_app = 'market'`,
        [r.id, r.workspace_id, ref, args.tokens.expiresIn ? new Date(Date.now() + args.tokens.expiresIn * 1000).toISOString() : null],
      );
      await q(
        `update public.store_connections set status = 'active', last_error_code = null,
                name = coalesce($2, name), timezone = coalesce($3, timezone), currency = coalesce($4, currency) where id = $1`,
        [r.id, args.store.name, args.store.timezone, args.store.currency],
      );
      await q(
        `insert into public.audit_log (workspace_id, actor_kind, action, entity_type, entity_id, metadata)
         values ($1::uuid, 'system', 'store.reconnected', 'store_connection', $2::text, $3)`,
        [r.workspace_id, r.id, JSON.stringify({ platform: "zid", external_store_id: args.store.externalId, client_id: r.client_id, via: "zid_app_market" })],
      );
    }
    return rows.length;
  });
  for (const ref of old) await deps.secrets.delete?.(ref).catch(() => {});
  return n;
}

/** Keep a freshly authorized, unknown store while its merchant signs up or signs in. Returns the browser's one-time key. */
export async function createPendingZidInstall(
  deps: { db: SqlExecutor; secrets: SecretStore },
  args: { store: ZidStore; tokens: ZidTokens },
): Promise<{ key: string }> {
  const key = newInstallKey();
  const ref = newSecretRef("zid");
  await deps.secrets.put(ref, packTokens(args.tokens));
  try {
    await deps.db.query(
      `insert into public.zid_pending_installs (token_hash, store_id, store_name, store_timezone, store_currency, secret_ref, expires_at)
       values ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))`,
      [hashInstallKey(key), args.store.externalId, args.store.name, args.store.timezone, args.store.currency, ref, ZID_PENDING_INSTALL_DAYS],
    );
  } catch (err) {
    await deps.secrets.delete?.(ref).catch(() => {});
    throw err;
  }
  return { key };
}

export interface PendingZidInstall {
  id: string;
  storeId: string;
  storeName: string | null;
  reservedFor: string | null;
  /** A GLIO workspace already paid for through this store (a merchant reinstalling under a new account). */
  storeHasWorkspace: boolean;
}

/**
 * The open install this browser (its key) or this signed-in person (a reservation) may finish.
 * A key reserved for someone else is not returned to another person.
 */
export async function findPendingZidInstall(
  db: SqlExecutor, args: { key?: string | null; userId?: string | null },
): Promise<PendingZidInstall | null> {
  const hash = args.key ? hashInstallKey(args.key) : null;
  if (!hash && !args.userId) return null;
  const [r] = await db.query(
    `select p.id, p.store_id, p.store_name, p.reserved_for,
            exists (select 1 from public.workspace_billing b where b.zid_store_id = p.store_id) as has_ws
     from public.zid_pending_installs p
     where p.claimed_at is null and p.expires_at > now()
       and ((p.token_hash = $1 and (p.reserved_for is null or p.reserved_for = $2::uuid)) or ($2::uuid is not null and p.reserved_for = $2::uuid))
     order by (p.token_hash = $1) desc nulls last, p.created_at desc limit 1`,
    [hash, args.userId ?? null],
  );
  if (!r) return null;
  return { id: r.id, storeId: r.store_id, storeName: r.store_name, reservedFor: r.reserved_for, storeHasWorkspace: r.has_ws === true };
}

/** The account just created from this install gets it, so its confirmation link works on any device. */
export async function reservePendingZidInstall(db: SqlExecutor, key: string, userId: string): Promise<boolean> {
  const rows = await db.query(
    `update public.zid_pending_installs set reserved_for = $2
     where token_hash = $1 and claimed_at is null and expires_at > now() and reserved_for is null returning id`,
    [hashInstallKey(key), userId],
  );
  return rows.length === 1;
}

/** True when this browser holds an open install that may create a GLIO account (the exception to invite-only). */
export async function pendingInstallAllowsSignUp(db: SqlExecutor, key: string | null | undefined): Promise<boolean> {
  if (!key) return false;
  const rows = await db.query(
    `select 1 from public.zid_pending_installs
     where token_hash = $1 and claimed_at is null and expires_at > now() and reserved_for is null`,
    [hashInstallKey(key)],
  );
  return rows.length === 1;
}

/** Lock an open install for this person, or explain why not. */
async function lockInstall(q: Query, installId: string, userId: string) {
  const [p] = await q(
    `select id, store_id, store_name, store_timezone, store_currency, secret_ref from public.zid_pending_installs
     where id = $1 and claimed_at is null and expires_at > now() and (reserved_for is null or reserved_for = $2::uuid) for update`,
    [installId, userId],
  );
  if (!p) throw Object.assign(new Error("This Zid installation is no longer open"), { code: "ZID_INSTALL_GONE" });
  return p as { id: string; store_id: string; store_name: string | null; store_timezone: string | null; store_currency: string | null; secret_ref: string };
}

const storeHasWorkspace = () => Object.assign(new Error("This store already has a GLIO workspace"), { code: "ZID_STORE_HAS_WORKSPACE" });

/** Run connectStore inside an open transaction. */
const inTx = (q: Query): SqlExecutor => ({ query: q, transaction: (fn) => fn(q) });

/**
 * Finish an install by creating the merchant's own workspace (kind "business", named after the store,
 * with its one client), paid for through Zid. One such workspace per store.
 */
export async function claimZidInstallNewWorkspace(
  deps: { db: SqlExecutor; secrets: SecretStore },
  args: { installId: string; userId: string },
): Promise<{ workspaceId: string; clientId: string }> {
  return deps.db.transaction(async (q) => {
    const p = await lockInstall(q, args.installId, args.userId);
    // Unique per store in the database too (two installs of one store finishing at the same moment).
    const [taken] = await q("select workspace_id from public.workspace_billing where zid_store_id = $1", [p.store_id]);
    if (taken) throw storeHasWorkspace();
    const name = (p.store_name ?? "").trim().slice(0, 200) || `Zid store ${p.store_id}`;
    const [ws] = await q("insert into public.workspaces (kind, name) values ('business', $1) returning id", [name]);
    const workspaceId = ws!.id as string;
    await q("insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'owner')", [workspaceId, args.userId]);
    const [client] = await q("insert into public.clients (workspace_id, name) values ($1, $2) returning id", [workspaceId, name]);
    const clientId = client!.id as string;
    await q("insert into public.workspace_billing (workspace_id, source, zid_store_id) values ($1, 'zid', $2)", [workspaceId, p.store_id])
      .catch((err: { code?: string }) => { throw err.code === "23505" ? storeHasWorkspace() : err; });
    await q(
      `insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, entity_type, entity_id, metadata)
       values ($1::uuid, 'user', $2::uuid, 'workspace.created', 'workspace', $3::text, $4)`,
      [workspaceId, args.userId, workspaceId, JSON.stringify({ source: "zid_app_market", zid_store_id: p.store_id })],
    );
    await connectFromInstall(q, deps, p, { workspaceId, clientId, userId: args.userId });
    return { workspaceId, clientId };
  });
}

/** Finish an install by attaching the store to a client the signed-in person manages (agencies; billing stays as it is). */
export async function claimZidInstallForClient(
  deps: { db: SqlExecutor; secrets: SecretStore },
  args: { installId: string; userId: string; workspaceId: string; clientId: string },
): Promise<void> {
  await deps.db.transaction(async (q) => {
    const p = await lockInstall(q, args.installId, args.userId);
    const [role] = await q(
      "select 1 from public.memberships where workspace_id = $1 and user_id = $2 and role in ('owner', 'manager')",
      [args.workspaceId, args.userId],
    );
    if (!role) throw Object.assign(new Error("Not allowed to connect a store to this client"), { code: "FORBIDDEN" });
    await connectFromInstall(q, deps, p, { workspaceId: args.workspaceId, clientId: args.clientId, userId: args.userId });
  });
}

async function connectFromInstall(
  q: Query,
  deps: { secrets: SecretStore },
  p: Awaited<ReturnType<typeof lockInstall>>,
  to: { workspaceId: string; clientId: string; userId: string },
): Promise<void> {
  const tokens = unpackTokens(await deps.secrets.get(p.secret_ref));
  await connectStore({ db: inTx(q), secrets: deps.secrets }, {
    workspaceId: to.workspaceId, clientId: to.clientId, userId: to.userId, platform: "zid", zidApp: "market",
    store: { externalId: p.store_id, name: p.store_name, timezone: p.store_timezone, currency: p.store_currency },
    tokens, secretRef: p.secret_ref,
  });
  await q("update public.zid_pending_installs set claimed_at = now(), claimed_workspace_id = $2 where id = $1", [p.id, to.workspaceId]);
}

/** Installs never finished within 7 days: their tokens leave Vault. Returns how many were removed. */
export async function purgeExpiredZidInstalls(deps: { db: SqlExecutor; secrets: SecretStore }): Promise<number> {
  const rows = await deps.db.query(
    "delete from public.zid_pending_installs where claimed_at is null and expires_at <= now() returning secret_ref");
  for (const r of rows) await deps.secrets.delete?.(r.secret_ref as string).catch(() => {});
  // Claimed rows only point at a workspace; drop them after a month (their tokens moved to the connection).
  await deps.db.query("delete from public.zid_pending_installs where claimed_at < now() - interval '30 days'");
  return rows.length;
}

export interface WorkspacePlan {
  /** Paid for through Zid. False = invited / billed directly: never paused here. */
  billed: boolean;
  access: ZidPlanAccess;
  planName: string | null;
  planType: string | null;
  endDate: string | null;
}

export async function workspacePlan(db: SqlExecutor, workspaceId: string, now = new Date()): Promise<WorkspacePlan> {
  const [r] = await db.query(
    `select m.installed, m.last_event, m.plan_name, m.plan_type, m.end_date, (m.store_id is not null) as known
     from public.workspace_billing b left join public.zid_market_stores m on m.store_id = b.zid_store_id
     where b.workspace_id = $1`,
    [workspaceId],
  );
  if (!r) return { billed: false, access: "active", planName: null, planType: null, endDate: null };
  const row = r.known ? (r as unknown as ZidPlanRow) : null;
  return {
    billed: true, access: zidPlanAccess(row, now), planName: r.plan_name ?? null, planType: r.plan_type ?? null,
    endDate: r.end_date ? new Date(r.end_date).toISOString() : null,
  };
}

/** Workspaces paid for through Zid whose plan has ended: scheduled jobs skip them. */
export async function workspacesWithEndedPlan(db: SqlExecutor, now = new Date()): Promise<Set<string>> {
  const rows = await db.query(
    `select b.workspace_id, m.installed, m.last_event, m.plan_type, m.end_date
     from public.workspace_billing b join public.zid_market_stores m on m.store_id = b.zid_store_id`,
  );
  return new Set(rows.filter((r) => zidPlanAccess(r as unknown as ZidPlanRow, now) === "ended").map((r) => r.workspace_id as string));
}
