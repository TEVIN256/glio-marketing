-- =============================================================================
-- 0035  Alert emails per person (ADR-070)
--
--   client_alert_deliveries  one row per alert and person it was emailed to.
--                            The notifier sends each owner/manager only the
--                            alerts they haven't had yet, so if one person's
--                            email fails it is retried for that person on the
--                            next run, without emailing the others twice.
--                            client_alerts.notified_at is still set once
--                            everyone who should get it has it.
--                            Written only by the server. The GLIO team (owners,
--                            managers, analysts) can read it; client viewers
--                            can't. Deleting the alert (90-day purge, account,
--                            store, client or workspace) or the person deletes
--                            the row.
--   client_alerts            unique (workspace_id, id), so a delivery can't
--                            point at another workspace's alert.
-- =============================================================================

alter table public.client_alerts add constraint client_alerts_workspace_id_key unique (workspace_id, id);

create table public.client_alert_deliveries (
  workspace_id  uuid not null,
  alert_id      uuid not null,
  user_id       uuid not null references auth.users (id) on delete cascade,
  sent_at       timestamptz not null default now(),
  primary key (alert_id, user_id),
  foreign key (workspace_id, alert_id) references public.client_alerts (workspace_id, id) on delete cascade
);
create index client_alert_deliveries_user_idx on public.client_alert_deliveries (user_id);

alter table public.client_alert_deliveries enable row level security;
create policy client_alert_deliveries_select on public.client_alert_deliveries for select to authenticated
  using (public.has_ws_role(workspace_id, array['owner', 'manager', 'analyst']));
-- No insert/update/delete policies: only the server writes deliveries.
create policy two_step_required on public.client_alert_deliveries as restrictive for all to authenticated
  using ((select public.session_mfa_ok())) with check ((select public.session_mfa_ok()));
revoke all on public.client_alert_deliveries from anon, authenticated;
grant select on public.client_alert_deliveries to authenticated;
grant select, insert, delete on public.client_alert_deliveries to service_role;
