-- =============================================================================
-- 0033  Per-client alert settings (ADR-067)
--
--   client_alert_settings  one row per client (no row = the defaults below):
--     disabled_kinds              alert kinds switched off for this client
--     spike_factor_pct            spend jump: the day is at least this % of the
--                                 7-day daily average (200 = twice)
--     spike_min_major             ...and at least this much (account currency)
--     break_even_days             below break-even: days looked at (2 to 7)
--     break_even_min_spend_major  ...with at least this much spent in them
--     orders_min_prior            orders stopped: orders needed over the 7 days
--                                 before (with orders every day)
--   The GLIO team (owners, managers, analysts) reads it; owners and managers
--   change it. Client viewers can't see it (alerts are team-only).
-- =============================================================================

create table public.client_alert_settings (
  client_id                   uuid primary key,
  workspace_id                uuid not null,
  disabled_kinds              text[] not null default '{}' check (disabled_kinds <@ array[
                                'sync_failing', 'delivery_stopped', 'spend_spike', 'below_break_even',
                                'store_sync_failing', 'orders_stopped', 'store_below_break_even']::text[]),
  spike_factor_pct            integer not null default 200 check (spike_factor_pct between 150 and 1000),
  spike_min_major             integer not null default 100 check (spike_min_major between 1 and 10000000),
  break_even_days             integer not null default 3   check (break_even_days between 2 and 7),
  break_even_min_spend_major  integer not null default 300 check (break_even_min_spend_major between 1 and 10000000),
  orders_min_prior            integer not null default 35  check (orders_min_prior between 7 and 1000000),
  updated_by                  uuid,                        -- no FK to auth.users (ADR-037)
  updated_at                  timestamptz not null default now(),
  foreign key (workspace_id, client_id) references public.clients (workspace_id, id) on delete cascade
);

alter table public.client_alert_settings enable row level security;
create policy client_alert_settings_select on public.client_alert_settings for select to authenticated
  using (public.has_ws_role(workspace_id, array['owner', 'manager', 'analyst']));
create policy client_alert_settings_insert on public.client_alert_settings for insert to authenticated
  with check (public.has_ws_role(workspace_id, array['owner', 'manager']));
create policy client_alert_settings_update on public.client_alert_settings for update to authenticated
  using (public.has_ws_role(workspace_id, array['owner', 'manager']))
  with check (public.has_ws_role(workspace_id, array['owner', 'manager']));
create policy client_alert_settings_delete on public.client_alert_settings for delete to authenticated
  using (public.has_ws_role(workspace_id, array['owner', 'manager']));
create policy two_step_required on public.client_alert_settings as restrictive for all to authenticated
  using ((select public.session_mfa_ok())) with check ((select public.session_mfa_ok()));
revoke all on public.client_alert_settings from anon, authenticated;
grant select, insert, update, delete on public.client_alert_settings to authenticated;
grant select on public.client_alert_settings to service_role;
