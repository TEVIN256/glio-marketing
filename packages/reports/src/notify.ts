import { createHash } from "node:crypto";
import type { SqlExecutor } from "@glio/sync";
import type { Mailer } from "./mailer.ts";
import type { WhatsAppSender } from "./whatsapp.ts";

/**
 * "Changes waiting for your approval" emails to a workspace's owners and
 * managers (the only people who can approve). Each pending request is
 * announced once (approval_requests.notified_at). People who turned the email
 * off (notification_settings.approvals_email = false) are skipped. The email
 * itself is rendered by the caller (the web app owns the wording).
 */

export interface PendingItem {
  id: string;
  workspace_id: string;
  client_id: string;
  client_name: string;
  kind: string;
  payload: Record<string, unknown> | null;
  reason: string | null;
  target_name: string | null;
  target_id: string | null;
  currency: string | null;
  requested_by: string | null;
  requested_by_agent: string | null;
  created_at: string;
}

export interface RenderedNotification {
  subject: string;
  html: string;
  text: string;
}

export interface NotifyDeps {
  db: SqlExecutor;
  mailer: Mailer;
  from: string;
  replyTo: string;
  render: (args: { workspaceId: string; workspaceName: string; items: PendingItem[] }) => RenderedNotification;
}

export interface NotifyResult {
  workspaceId: string;
  items: number;
  recipients: number;
  sent: number;
  failed: number;
  /** Alerts only (ADR-071): WhatsApp messages, counted apart from the emails in sent/failed. */
  whatsappSent?: number;
  whatsappFailed?: number;
  /** Error codes of failed sends (never the message text), for the logs. */
  errors?: string[];
}

/**
 * Announce every pending, unexpired, not-yet-announced request, per workspace.
 * `workspaceId` limits it to one workspace; `excludeUserId` skips the person
 * whose own action created the requests (they already know). Requests are
 * marked as announced when at least one email was sent, or when nobody needs
 * telling; if every send failed they stay unmarked and are retried next time.
 */
export async function notifyPendingApprovals(
  deps: NotifyDeps,
  args: { workspaceId?: string; excludeUserId?: string } = {},
): Promise<NotifyResult[]> {
  const items = (await deps.db.query(
    `select r.id, r.workspace_id, r.client_id, c.name as client_name, r.kind, r.payload, r.reason, r.target_name, r.target_id,
            a.currency, r.requested_by, r.requested_by_agent, r.created_at::text
     from public.approval_requests r
     join public.clients c on c.id = r.client_id
     left join public.ad_accounts a on a.id = r.ad_account_id
     where r.status = 'pending' and r.notified_at is null and (r.expires_at is null or r.expires_at > now())
       and ($1::uuid is null or r.workspace_id = $1)
     order by r.workspace_id, r.created_at`,
    [args.workspaceId ?? null],
  )) as PendingItem[];

  const results: NotifyResult[] = [];
  for (const ws of new Set(items.map((i) => i.workspace_id))) {
    const wsItems = items.filter((i) => i.workspace_id === ws);
    const ids = wsItems.map((i) => i.id);
    const [workspace] = await deps.db.query("select name from public.workspaces where id = $1", [ws]);
    const people = await deps.db.query(
      `select u.id, u.email from public.memberships m
       join auth.users u on u.id = m.user_id
       left join public.notification_settings s on s.workspace_id = m.workspace_id and s.user_id = m.user_id
       where m.workspace_id = $1 and m.role in ('owner', 'manager') and coalesce(s.approvals_email, true)
         and u.email is not null and ($2::uuid is null or u.id <> $2)
       order by u.email`,
      [ws, args.excludeUserId ?? null],
    );
    const result: NotifyResult = { workspaceId: ws, items: wsItems.length, recipients: people.length, sent: 0, failed: 0 };

    if (people.length > 0) {
      const email = deps.render({ workspaceId: ws, workspaceName: workspace?.name ?? "", items: wsItems });
      const batch = createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 16);
      for (const p of people) {
        try {
          await deps.mailer.send({
            from: deps.from, to: p.email, replyTo: deps.replyTo, subject: email.subject, html: email.html, text: email.text,
            idempotencyKey: `glio-approvals-${batch}-${p.id}`,
          });
          result.sent++;
        } catch {
          result.failed++;
        }
      }
    }

    if (people.length === 0 || result.sent > 0) {
      await deps.db.query("update public.approval_requests set notified_at = now() where id = any($1::uuid[]) and notified_at is null", [ids]);
      await deps.db.query(
        `insert into public.audit_log (workspace_id, actor_kind, actor_label, action, entity_type, entity_id, metadata)
         values ($1::uuid, 'system', 'notifier', 'approval.notified', 'workspace', $1::text, $2)`,
        [ws, JSON.stringify({ requests: ids.length, recipients: people.length, sent: result.sent, failed: result.failed })],
      );
    }
    results.push(result);
  }
  return results;
}

/** An ad platform connection whose token stops working soon (or already did). */
export interface ExpiringConnection {
  ad_account_id: string;
  workspace_id: string;
  client_id: string;
  client_name: string;
  platform: string;
  account_name: string | null;
  external_id: string;
  expires_at: string;
}

export interface ExpiryNotifyDeps {
  db: SqlExecutor;
  mailer: Mailer;
  from: string;
  replyTo: string;
  render: (args: { workspaceId: string; workspaceName: string; items: ExpiringConnection[] }) => RenderedNotification;
}

/** Days before a token's expiry when owners/managers are emailed (ADR-047). */
export const TOKEN_EXPIRY_NOTICE_DAYS = 7;

/**
 * "Reconnect before it stops" emails: every active ad account whose token expires within
 * TOKEN_EXPIRY_NOTICE_DAYS (or has expired) and hasn't been announced, to the workspace's owners and
 * managers (the people who can reconnect). Sent once per token (ad_account_credentials
 * .expiry_notified_at; a reconnect clears it). If every send fails, it is retried next time.
 */
export async function notifyExpiringConnections(deps: ExpiryNotifyDeps): Promise<NotifyResult[]> {
  const items = (await deps.db.query(
    `select a.id as ad_account_id, a.workspace_id, a.client_id, c.name as client_name, a.platform, a.name as account_name,
            a.external_id, cr.expires_at::text as expires_at
     from public.ad_account_credentials cr
     join public.ad_accounts a on a.id = cr.ad_account_id and a.status = 'active'
     join public.clients c on c.id = a.client_id
     where cr.expires_at is not null and cr.expiry_notified_at is null
       and cr.expires_at <= now() + ($1 || ' days')::interval
     order by a.workspace_id, cr.expires_at`,
    [String(TOKEN_EXPIRY_NOTICE_DAYS)],
  )) as ExpiringConnection[];

  const results: NotifyResult[] = [];
  for (const ws of new Set(items.map((i) => i.workspace_id))) {
    const wsItems = items.filter((i) => i.workspace_id === ws);
    const ids = wsItems.map((i) => i.ad_account_id);
    const [workspace] = await deps.db.query("select name from public.workspaces where id = $1", [ws]);
    const people = await deps.db.query(
      `select u.id, u.email from public.memberships m join auth.users u on u.id = m.user_id
       where m.workspace_id = $1 and m.role in ('owner', 'manager') and u.email is not null order by u.email`,
      [ws],
    );
    const result: NotifyResult = { workspaceId: ws, items: wsItems.length, recipients: people.length, sent: 0, failed: 0 };
    if (people.length > 0) {
      const email = deps.render({ workspaceId: ws, workspaceName: workspace?.name ?? "", items: wsItems });
      const batch = createHash("sha256").update(wsItems.map((i) => `${i.ad_account_id}@${i.expires_at}`).join(",")).digest("hex").slice(0, 16);
      for (const p of people) {
        try {
          await deps.mailer.send({
            from: deps.from, to: p.email, replyTo: deps.replyTo, subject: email.subject, html: email.html, text: email.text,
            idempotencyKey: `glio-token-expiry-${batch}-${p.id}`,
          });
          result.sent++;
        } catch {
          result.failed++;
        }
      }
    }
    if (people.length === 0 || result.sent > 0) {
      await deps.db.query(
        "update public.ad_account_credentials set expiry_notified_at = now() where ad_account_id = any($1::uuid[]) and expiry_notified_at is null",
        [ids],
      );
      await deps.db.query(
        `insert into public.audit_log (workspace_id, actor_kind, actor_label, action, entity_type, entity_id, metadata)
         values ($1::uuid, 'system', 'notifier', 'connection.expiry_notified', 'workspace', $1::text, $2)`,
        [ws, JSON.stringify({ accounts: ids.length, recipients: people.length, sent: result.sent, failed: result.failed })],
      );
    }
    results.push(result);
  }
  return results;
}

/** A daily alert (ADR-063) with the names the email needs. */
export interface AlertItem {
  id: string;
  workspace_id: string;
  client_id: string;
  client_name: string;
  /** exactly one of these: the alert is about an ad account or a connected store (ADR-064) */
  ad_account_id: string | null;
  store_connection_id: string | null;
  /** the ad platform, or the store platform ("zid", "salla"); name and external id of the account or store */
  platform: string;
  account_name: string | null;
  external_id: string;
  kind: "sync_failing" | "delivery_stopped" | "spend_spike" | "below_break_even" | "store_sync_failing" | "orders_stopped" | "orders_dropped" | "store_below_break_even";
  date: string;
  details: Record<string, unknown>;
}

export interface AlertNotifyDeps {
  db: SqlExecutor;
  mailer: Mailer;
  from: string;
  replyTo: string;
  render: (args: { workspaceId: string; workspaceName: string; items: AlertItem[] }) => RenderedNotification;
  /** WhatsApp (ADR-071), when configured: the sender and the template's body variables for a person's alerts. */
  whatsapp?: {
    sender: WhatsAppSender;
    render: (args: { workspaceId: string; workspaceName: string; items: AlertItem[] }) => string[];
  };
}

/** Alerts older than this (in days) are no longer emailed (they'd arrive out of date); they stay visible in GLIO. */
export const ALERT_EMAIL_MAX_AGE_DAYS = 2;

/**
 * "Needs attention" emails (ADR-063): every alert not yet announced, from the last ALERT_EMAIL_MAX_AGE_DAYS days,
 * to the workspace's owners and managers who haven't turned these emails off (notification_settings.alerts_email),
 * and on WhatsApp to those who turned that on (alerts_whatsapp, ADR-071; only when WhatsApp is configured).
 * One message per person, channel and workspace, with only the alerts that person hasn't had on that channel
 * (client_alert_deliveries, ADR-070): a failed send is retried at the next run for that person and channel only.
 * An alert is marked as announced once every person and channel that should get it has it, or when nobody needs
 * telling.
 */
export async function notifyClientAlerts(deps: AlertNotifyDeps, args: { today: string }): Promise<NotifyResult[]> {
  // One run at a time (the 08:00 and 08:30 jobs can overlap): deliveries are read before sending, and WhatsApp has
  // no idempotency key, so two runs could message the same person twice. The lock lives in its own transaction,
  // which only holds it; the work runs on other connections and commits as it goes.
  return deps.db.transaction(async (q) => {
    const [lock] = await q("select pg_try_advisory_xact_lock(hashtext('glio:notify-client-alerts')) as ok");
    return lock?.ok ? notifyClientAlertsNow(deps, args) : [];
  });
}

async function notifyClientAlertsNow(deps: AlertNotifyDeps, args: { today: string }): Promise<NotifyResult[]> {
  const items = (await deps.db.query(
    `select al.id, al.workspace_id, al.client_id, c.name as client_name, al.ad_account_id, al.store_connection_id,
            coalesce(a.platform, st.platform) as platform, coalesce(a.name, st.name) as account_name,
            coalesce(a.external_id, st.external_store_id) as external_id, al.kind, al.date::text as date, al.details
     from public.client_alerts al
     left join public.ad_accounts a on a.id = al.ad_account_id
     left join public.store_connections st on st.id = al.store_connection_id
     join public.clients c on c.id = al.client_id
     where al.notified_at is null and al.date >= $1::date - $2::int
     order by al.workspace_id, c.name, al.kind, coalesce(a.name, st.name)`,
    [args.today, ALERT_EMAIL_MAX_AGE_DAYS],
  )) as AlertItem[];

  const results: NotifyResult[] = [];
  for (const ws of new Set(items.map((i) => i.workspace_id))) {
    const wsItems = items.filter((i) => i.workspace_id === ws);
    const ids = wsItems.map((i) => i.id);
    const [workspace] = await deps.db.query("select name from public.workspaces where id = $1", [ws]);
    const workspaceName = (workspace?.name as string | undefined) ?? "";
    const people = await deps.db.query(
      `select u.id, case when coalesce(s.alerts_email, true) then u.email end as email,
              case when coalesce(s.alerts_whatsapp, false) then s.whatsapp_number end as whatsapp
       from public.memberships m
       join auth.users u on u.id = m.user_id
       left join public.notification_settings s on s.workspace_id = m.workspace_id and s.user_id = m.user_id
       where m.workspace_id = $1 and m.role in ('owner', 'manager')
       order by u.email`,
      [ws],
    );
    type Target = { userId: string; channel: "email" | "whatsapp"; to: string };
    const targets: Target[] = [];
    for (const p of people) {
      if (p.email) targets.push({ userId: p.id, channel: "email", to: p.email });
      if (p.whatsapp && deps.whatsapp) targets.push({ userId: p.id, channel: "whatsapp", to: p.whatsapp });
    }
    const had = new Set((await deps.db.query(
      "select alert_id, user_id, channel from public.client_alert_deliveries where alert_id = any($1::uuid[])", [ids],
    )).map((d) => `${d.alert_id}:${d.user_id}:${d.channel}`));
    const recipients = new Set(targets.map((x) => x.userId)).size;
    const result: NotifyResult = { workspaceId: ws, items: wsItems.length, recipients, sent: 0, failed: 0, whatsappSent: 0, whatsappFailed: 0 };
    const errors = new Set<string>();
    const emails = new Map<string, RenderedNotification>();
    for (const x of targets) {
      const mine = wsItems.filter((i) => !had.has(`${i.id}:${x.userId}:${x.channel}`));
      if (mine.length === 0) continue;
      const mineIds = mine.map((i) => i.id);
      const key = mineIds.join(",");
      try {
        if (x.channel === "email") {
          const email = emails.get(key) ?? deps.render({ workspaceId: ws, workspaceName, items: mine });
          emails.set(key, email);
          const batch = createHash("sha256").update(key).digest("hex").slice(0, 16);
          await deps.mailer.send({
            from: deps.from, to: x.to, replyTo: deps.replyTo, subject: email.subject, html: email.html, text: email.text,
            idempotencyKey: `glio-alerts-${batch}-${x.userId}`,
          });
          result.sent++;
        } else {
          await deps.whatsapp!.sender.send({ to: x.to, params: deps.whatsapp!.render({ workspaceId: ws, workspaceName, items: mine }) });
          result.whatsappSent!++;
        }
      } catch (err) {
        if (x.channel === "email") result.failed++;
        else result.whatsappFailed!++;
        errors.add(typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : "UNKNOWN");
        continue;
      }
      await deps.db.query(
        `insert into public.client_alert_deliveries (workspace_id, alert_id, user_id, channel)
         select $1::uuid, unnest($2::uuid[]), $3::uuid, $4 on conflict do nothing`,
        [ws, mineIds, x.userId, x.channel],
      );
    }
    if (errors.size) result.errors = [...errors];
    // Announced = every person and channel that should get it has it (with nobody to tell, at once).
    await deps.db.query(
      `update public.client_alerts al set notified_at = now()
       where al.id = any($1::uuid[]) and al.notified_at is null
         and not exists (select 1 from unnest($2::uuid[], $3::text[]) as t(user_id, channel)
                         where not exists (select 1 from public.client_alert_deliveries d
                                           where d.alert_id = al.id and d.user_id = t.user_id and d.channel = t.channel))`,
      [ids, targets.map((x) => x.userId), targets.map((x) => x.channel)],
    );
    if (targets.length === 0 || result.sent > 0 || result.whatsappSent! > 0) {
      await deps.db.query(
        `insert into public.audit_log (workspace_id, actor_kind, actor_label, action, entity_type, entity_id, metadata)
         values ($1::uuid, 'system', 'notifier', 'alerts.notified', 'workspace', $1::text, $2)`,
        [ws, JSON.stringify({ alerts: ids.length, recipients, sent: result.sent, failed: result.failed,
          whatsapp_sent: result.whatsappSent, whatsapp_failed: result.whatsappFailed })],
      );
    }
    results.push(result);
  }
  return results;
}
