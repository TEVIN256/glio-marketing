-- =============================================================================
-- 0027  Two-step sign-in (ADR-058)
--
--   A person who has turned on two-step sign-in (a verified authenticator app in
--   Supabase Auth, auth.mfa_factors) must enter its code before the database
--   gives them anything. Their session is 'aal1' after the password and 'aal2'
--   after the code (the `aal` claim of the access token).
--
--   session_mfa_ok()     true when the session has the code ('aal2'), or the
--                        person has no verified second factor (then the
--                        password is all they set up).
--   two_step_required    a RESTRICTIVE policy on every table with row-level
--                        security: it is ANDed with the table's own policies,
--                        so an aal1 session of such a person sees and changes
--                        nothing. Wrapped in (select ...) so Postgres evaluates
--                        it once per query, not per row.
--   decide_approval,     the two functions signed-in users call that bypass
--   accept_invitation    row-level security (security definer): same bodies as
--                        before, plus the same check first.
--
--   The tenancy test fails if a table or such a function misses the check.
--   The server connection (service role / postgres) is unaffected; the app
--   checks the second step itself before using it (requireUser).
-- =============================================================================

create or replace function public.session_mfa_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.status = 'verified'
      )
$$;
revoke all on function public.session_mfa_ok() from public, anon;
grant execute on function public.session_mfa_ok() to authenticated, service_role;

do $$
declare
  t record;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
  loop
    execute format('drop policy if exists two_step_required on public.%I', t.relname);
    execute format(
      'create policy two_step_required on public.%I as restrictive for all to authenticated '
      'using ((select public.session_mfa_ok())) with check ((select public.session_mfa_ok()))', t.relname);
  end loop;
end
$$;

create or replace function public.decide_approval(p_id uuid, p_approve boolean, p_note text default null)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  r public.approval_requests;
begin
  if not public.session_mfa_ok() then
    raise exception 'two-step sign-in required' using errcode = '42501';
  end if;
  select * into r from public.approval_requests where id = p_id for update;
  if r.id is null or not public.can_see_client(r.workspace_id, r.client_id) then
    raise exception 'approval request not found' using errcode = 'P0002';
  end if;
  if not public.has_ws_role(r.workspace_id, array['owner', 'manager']) then
    raise exception 'only owners and managers decide' using errcode = '42501';
  end if;
  if r.status <> 'pending' then
    raise exception 'approval request is %', r.status using errcode = '55000';
  end if;
  if r.expires_at is not null and r.expires_at < now() then
    update public.approval_requests set status = 'expired' where id = p_id;
    return 'expired';
  end if;
  update public.approval_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = left(p_note, 500)
   where id = p_id;
  insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, entity_type, entity_id, metadata)
  values (r.workspace_id, 'user', auth.uid(),
          case when p_approve then 'approval.approved' else 'approval.rejected' end,
          'approval_request', p_id::text,
          jsonb_build_object('kind', r.kind, 'client_id', r.client_id, 'target_id', r.target_id));
  return case when p_approve then 'approved' else 'rejected' end;
end;
$$;
revoke all on function public.decide_approval(uuid, boolean, text) from public, anon;
grant execute on function public.decide_approval(uuid, boolean, text) to authenticated;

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
  select lower(u.email) into me from auth.users u where u.id = auth.uid();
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
revoke all on function public.accept_invitation(text) from public, anon;
grant execute on function public.accept_invitation(text) to authenticated;
