-- =============================================================================
-- 0028  Require two-step sign-in for owners and managers (ADR-059)
--
--   workspaces.require_two_step   owner's choice per workspace, off by default.
--   ws_role, can_see_client       the helpers every policy uses: in a workspace
--                                 that requires it, an owner or manager whose
--                                 session hasn't entered a code ('aal2') has no
--                                 role there, so they see and change nothing in
--                                 it. Analysts and client viewers are unaffected.
--   set_workspace_two_step()      the only way to change the setting: owners,
--                                 from a session that entered a code (so the
--                                 person turning it on can't lock themselves
--                                 out), audited. Direct updates of the column
--                                 are not granted.
--   memberships_select           own membership row hidden while gated too.
--   two_step_requiring_workspaces()  the caller's own workspaces that require it
--                                 of them (names only), so the app can send them
--                                 to set it up and refuse removing their last
--                                 device.
-- =============================================================================

alter table public.workspaces add column if not exists require_two_step boolean not null default false;

-- Same as before, plus the requirement. Each lookup is by primary key, once per call.
create or replace function public.ws_role(ws uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from public.memberships m
  join public.workspaces w on w.id = m.workspace_id
  where m.workspace_id = ws and m.user_id = auth.uid()
    and (not w.require_two_step or m.role not in ('owner', 'manager') or coalesce(auth.jwt() ->> 'aal', '') = 'aal2')
$$;

create or replace function public.can_see_client(ws uuid, cid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    join public.workspaces w on w.id = m.workspace_id
    where m.workspace_id = ws
      and m.user_id = auth.uid()
      and (m.role in ('owner', 'manager', 'analyst')
           or (m.role = 'client_viewer' and m.client_id = cid))
      and (not w.require_two_step or m.role not in ('owner', 'manager') or coalesce(auth.jwt() ->> 'aal', '') = 'aal2')
  )
$$;

-- A member's own membership row follows the same rule (several server actions read their role from it), so a gated
-- owner or manager can't see their role there either. Otherwise unchanged.
drop policy if exists memberships_select on public.memberships;
create policy memberships_select on public.memberships for select to authenticated
  using ((user_id = auth.uid() and public.is_member(workspace_id)) or public.has_ws_role(workspace_id, array['owner', 'manager']));

-- Owners keep updating the other columns as before; require_two_step only through the function below.
revoke update on public.workspaces from authenticated;
grant update (kind, name, default_currency, timezone, locale) on public.workspaces to authenticated;

create or replace function public.set_workspace_two_step(p_ws uuid, p_required boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not public.session_mfa_ok() or coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' then
    raise exception 'turn on two-step sign-in and sign in with a code first' using errcode = '42501';
  end if;
  if not public.has_ws_role(p_ws, array['owner']) then
    raise exception 'only owners change this' using errcode = '42501';
  end if;
  update public.workspaces set require_two_step = p_required where id = p_ws and require_two_step <> p_required;
  if found then
    insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, entity_type, entity_id)
    values (p_ws, 'user', auth.uid(),
            case when p_required then 'workspace.two_step_required' else 'workspace.two_step_optional' end,
            'workspace', p_ws::text);
  end if;
  return p_required;
end;
$$;
revoke all on function public.set_workspace_two_step(uuid, boolean) from public, anon;
grant execute on function public.set_workspace_two_step(uuid, boolean) to authenticated;

create or replace function public.two_step_requiring_workspaces() returns setof text
language sql stable security definer set search_path = '' as $$
  select w.name from public.memberships m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = auth.uid() and m.role in ('owner', 'manager') and w.require_two_step
  order by w.name
$$;
revoke all on function public.two_step_requiring_workspaces() from public, anon;
grant execute on function public.two_step_requiring_workspaces() to authenticated;
