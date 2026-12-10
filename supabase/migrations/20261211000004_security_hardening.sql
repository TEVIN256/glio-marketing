-- =============================================================================
-- 0039  Security hardening after the whole-app review (ADR-076)
--
--   No cross-workspace path was found. This closes what a signed-in user could do by
--   calling the database directly (PostgREST with their own sign-in) that the app never
--   offers, and makes GLIO invite-only for now.
--
--   platform_config      one row: open_signup (default false). While false, only someone
--                        who already owns a workspace may create another (create_workspace);
--                        new people join through invitations.
--   audit_log            users may add only the entries the app writes, as themselves, now,
--                        with metadata under 8 kB; member.* entries need an owner.
--   ad_accounts          users can no longer insert, change or delete them (the app does it
--                        on the server, with Vault clean-up and an audit entry).
--   clients              no direct delete; only the name can be changed directly.
--   workspaces           no direct delete (the Team page deletes on the server).
--   memberships          owners can't add, change or remove another owner directly; only
--                        role and client can be changed.
--   notification_settings  no direct delete, and the WhatsApp test time can't be set on insert
--                        (deleting and re-adding the row reset the once-a-minute limit).
--   report_shares / invitations  can only be revoked, never revived.
--   approval_requests    a user's request must expire within 7 days, carry no decision note,
--                        and be dated now.
--   updated_by / started_by  set from the signed-in user by trigger (couldn't be faked).
--   accept_invitation    the signed-in email must be confirmed.
-- =============================================================================

-- --- Invite-only ------------------------------------------------------------
create table public.platform_config (
  id          boolean primary key default true check (id),
  open_signup boolean not null default false,
  updated_at  timestamptz not null default now()
);
insert into public.platform_config (id) values (true);
alter table public.platform_config enable row level security;
-- no permissive policies and no grants to users: server only (the two-step policy is there like on every table)
create policy two_step_required on public.platform_config as restrictive for all to authenticated
  using ((select public.session_mfa_ok())) with check ((select public.session_mfa_ok()));
revoke all on public.platform_config from anon, authenticated;
grant select on public.platform_config to service_role;

create or replace function public.create_workspace(p_name text, p_kind text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_ws   uuid;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = 'insufficient_privilege';
  end if;
  -- Invite-only (ADR-076): new people join a workspace through an invitation.
  if not coalesce((select open_signup from public.platform_config where id), false)
     and not exists (select 1 from public.memberships m where m.user_id = v_user and m.role = 'owner') then
    raise exception 'GLIO is invite-only' using errcode = '42501';
  end if;

  insert into public.workspaces (kind, name) values (p_kind, p_name)
  returning id into v_ws;

  insert into public.memberships (workspace_id, user_id, role)
  values (v_ws, v_user, 'owner');

  if p_kind = 'business' then
    insert into public.clients (workspace_id, name) values (v_ws, p_name);
  end if;

  insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, entity_type, entity_id)
  values (v_ws, 'user', v_user, 'workspace.created', 'workspace', v_ws::text);

  return v_ws;
end;
$$;

-- --- Audit log: only the entries the app writes --------------------------------
drop policy audit_log_insert on public.audit_log;
create policy audit_log_insert on public.audit_log for insert to authenticated
  with check (
    actor_kind = 'user' and actor_user_id = auth.uid() and actor_label is null
    and public.is_member(workspace_id)
    and created_at between now() - interval '1 minute' and now() + interval '1 minute'
    and pg_column_size(metadata) <= 8192
    and (
      action in ('client.viewed', 'report.viewed', 'figure.viewed',
                 'member.two_step_on', 'member.two_step_off', 'member.two_step_device_added', 'member.two_step_device_removed')
      or (public.has_ws_role(workspace_id, array['owner', 'manager', 'analyst'])
          and action in ('approval.requested', 'onboarding.item_updated', 'onboarding.completed', 'onboarding.reopened',
                         'report_schedule.updated', 'client.margin_updated', 'alert_settings.updated',
                         'client.value_sources_updated', 'guardrails.updated', 'suggestion_settings.updated',
                         'report.shared', 'report.share_revoked'))
      or (public.has_ws_role(workspace_id, array['owner'])
          and action in ('member.invited', 'member.invite_revoked', 'member.role_changed', 'member.removed'))
    )
  );

-- --- Ad accounts, clients, workspaces: no direct deletes ------------------------
drop policy ad_accounts_insert on public.ad_accounts;
drop policy ad_accounts_update on public.ad_accounts;
drop policy ad_accounts_delete on public.ad_accounts;
revoke insert, update, delete on public.ad_accounts from authenticated;

drop policy clients_delete on public.clients;
revoke delete on public.clients from authenticated;
revoke update on public.clients from authenticated;
grant update (name) on public.clients to authenticated;

drop policy workspaces_delete on public.workspaces;
revoke delete on public.workspaces from authenticated;

-- --- Memberships: owners are only added by create_workspace -----------------------
drop policy memberships_insert on public.memberships;
drop policy memberships_update on public.memberships;
drop policy memberships_delete on public.memberships;
create policy memberships_insert on public.memberships for insert to authenticated
  with check (public.has_ws_role(workspace_id, array['owner']) and user_id <> auth.uid() and role <> 'owner');
create policy memberships_update on public.memberships for update to authenticated
  using (public.has_ws_role(workspace_id, array['owner']) and user_id <> auth.uid() and role <> 'owner')
  with check (public.has_ws_role(workspace_id, array['owner']) and user_id <> auth.uid() and role <> 'owner');
create policy memberships_delete on public.memberships for delete to authenticated
  using (public.has_ws_role(workspace_id, array['owner']) and user_id <> auth.uid() and role <> 'owner');
revoke update on public.memberships from authenticated;
grant update (role, client_id) on public.memberships to authenticated;

-- --- Notification settings: the WhatsApp test limit can't be reset ----------------
drop policy notification_settings_delete on public.notification_settings;
revoke delete on public.notification_settings from authenticated;
revoke insert on public.notification_settings from authenticated;
grant insert (workspace_id, user_id, approvals_email, alerts_email, alerts_whatsapp, whatsapp_number, updated_at)
  on public.notification_settings to authenticated;

-- --- Share links and invitations: revoke only, never revive -----------------------
drop policy report_shares_update on public.report_shares;
create policy report_shares_update on public.report_shares for update to authenticated
  using (public.has_ws_role(workspace_id, array['owner', 'manager']) and revoked_at is null)
  with check (public.has_ws_role(workspace_id, array['owner', 'manager'])
              and revoked_at is not null and revoked_at <= now() + interval '1 minute');
drop policy invitations_update on public.invitations;
create policy invitations_update on public.invitations for update to authenticated
  using (public.has_ws_role(workspace_id, array['owner']) and revoked_at is null and accepted_at is null)
  with check (public.has_ws_role(workspace_id, array['owner'])
              and revoked_at is not null and revoked_at <= now() + interval '1 minute');

-- --- Approval requests: expire within 7 days, dated now, no decision note ---------
drop policy approval_requests_insert on public.approval_requests;
create policy approval_requests_insert on public.approval_requests for insert to authenticated
  with check (public.has_ws_role(workspace_id, array['owner', 'manager', 'analyst'])
              and requested_by = auth.uid() and requested_by_agent is null
              and status = 'pending' and decided_by is null and decided_at is null and decision_note is null
              and before_state is null and after_state is null and executed_by is null and executed_at is null
              and error_code is null and undo_of is null and notified_at is null
              and expires_at is not null and expires_at <= now() + interval '7 days'
              and created_at between now() - interval '1 minute' and now() + interval '1 minute');

-- --- "Who changed it" comes from the sign-in, not from the request ----------------
create function public.stamp_updated_by() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null then
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;
create function public.stamp_started_by() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.started_by := old.started_by;
  elsif auth.uid() is not null then
    new.started_by := auth.uid();
  end if;
  return new;
end;
$$;
revoke all on function public.stamp_updated_by(), public.stamp_started_by() from public, anon, authenticated;
create trigger report_schedules_stamp before insert or update on public.report_schedules
  for each row execute function public.stamp_updated_by();
create trigger client_guardrails_stamp before insert or update on public.client_guardrails
  for each row execute function public.stamp_updated_by();
create trigger suggestion_settings_stamp before insert or update on public.suggestion_settings
  for each row execute function public.stamp_updated_by();
create trigger client_economics_stamp before insert or update on public.client_economics
  for each row execute function public.stamp_updated_by();
create trigger client_alert_settings_stamp before insert or update on public.client_alert_settings
  for each row execute function public.stamp_updated_by();
create trigger onboarding_items_stamp before insert or update on public.onboarding_items
  for each row execute function public.stamp_updated_by();
create trigger client_onboarding_stamp before insert or update on public.client_onboarding
  for each row execute function public.stamp_started_by();

-- --- Invitations: only a confirmed email can accept --------------------------------
create or replace function public.accept_invitation(p_token_hash text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  i public.invitations;
  me text;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not public.session_mfa_ok() then
    raise exception 'two-step sign-in required' using errcode = '42501';
  end if;
  select * into i from public.invitations where token_hash = p_token_hash for update;
  if i.id is null then
    raise exception 'invitation not found' using errcode = 'P0002';
  end if;
  if i.accepted_at is not null or i.revoked_at is not null or i.expires_at < now() then
    raise exception 'invitation is no longer valid' using errcode = '55000';
  end if;
  select lower(u.email) into me from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null;
  if me is distinct from i.email then
    raise exception 'signed in with a different email than the one invited' using errcode = '42501';
  end if;
  -- Already a member: keep the current role (an invite never changes it).
  insert into public.memberships (workspace_id, user_id, role, client_id)
  values (i.workspace_id, auth.uid(), i.role, i.client_id)
  on conflict (workspace_id, user_id) do nothing;
  update public.invitations set accepted_at = now(), accepted_by = auth.uid() where id = i.id;
  insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, entity_type, entity_id, metadata)
  values (i.workspace_id, 'user', auth.uid(), 'member.joined', 'invitation', i.id::text,
          jsonb_build_object('role', i.role, 'client_id', i.client_id, 'invited_by', i.invited_by));
  return i.workspace_id;
end;
$$;
