-- =============================================================================
-- 0029  Daily alerts (ADR-063)
--
--   client_alerts  one row per ad account, kind and day when the daily check
--                  finds something that needs attention:
--                    sync_failing      the account's latest data refresh failed
--                    delivery_stopped  it spent on most of the 7 days before,
--                                      and nothing on the day
--                    spend_spike       it spent at least twice its usual daily
--                                      amount on the day
--                  details holds the stored figures behind it (minor units,
--                  currency, error code), never anything new. notified_at: the
--                  owners/managers were emailed (once per alert).
--                  Written only by the server (daily job). The GLIO team
--                  (owners, managers, analysts) can read it; client viewers
--                  can't. Deleting the account/client/workspace deletes it.
--   notification_settings.alerts_email
--                  per person and workspace: whether they want the alert
--                  emails (default yes, like approvals_email).
-- =============================================================================

create table public.client_alerts (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null,
  client_id      uuid not null,
  ad_account_id  uuid not null,
  kind           text not null check (kind in ('sync_failing', 'delivery_stopped', 'spend_spike')),
  date           date not null,
  details        jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at     timestamptz not null default now(),
  notified_at    timestamptz,
  unique (ad_account_id, kind, date),
  foreign key (workspace_id, client_id, ad_account_id)
    references public.ad_accounts (workspace_id, client_id, id) on delete cascade
);
create index client_alerts_workspace_idx on public.client_alerts (workspace_id, date desc);
create index client_alerts_unnotified_idx on public.client_alerts (workspace_id) where notified_at is null;

alter table public.client_alerts enable row level security;
create policy client_alerts_select on public.client_alerts for select to authenticated
  using (public.has_ws_role(workspace_id, array['owner', 'manager', 'analyst']));
-- No insert/update/delete policies: only the server writes alerts.
create policy two_step_required on public.client_alerts as restrictive for all to authenticated
  using ((select public.session_mfa_ok())) with check ((select public.session_mfa_ok()));
revoke all on public.client_alerts from anon, authenticated;
grant select on public.client_alerts to authenticated;
grant select, insert, update, delete on public.client_alerts to service_role;

alter table public.notification_settings add column if not exists alerts_email boolean not null default true;
