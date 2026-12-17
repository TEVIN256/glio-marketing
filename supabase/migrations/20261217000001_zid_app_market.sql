-- =============================================================================
-- 0040  GLIO on the Zid App Market (ADR-079)
--
--   A merchant installs GLIO from the Zid App Market, pays a plan through Zid, and gets
--   their own GLIO workspace. GLIO itself stays invite-only for everyone else.
--
--   zid_market_stores     one row per Zid store that installed the App Market app: is it
--                         installed, and its plan as Zid last reported it (app events).
--                         No merchant email or phone is kept. Server only.
--   zid_pending_installs  a store that went through Zid's permission page but isn't tied to
--                         a GLIO workspace yet (the merchant is creating an account or signing
--                         in). The tokens wait in Vault; the browser holds a one-time key whose
--                         SHA-256 is stored here. Expires after 7 days. Server only.
--   workspace_billing     a workspace paid for through Zid (created from an install). Members
--                         can read it (to show the plan); nobody can write it but the server.
--   store_credentials     zid_app: which Zid app the tokens belong to ('private' = the per-store
--                         private app WAKE UP uses, 'market' = the App Market app), so a token
--                         refresh uses that app's keys and an uninstall only drops market tokens.
-- =============================================================================

create table public.zid_market_stores (
  store_id        text primary key check (length(store_id) between 1 and 100),
  store_uuid      uuid,
  installed       boolean not null default false,
  plan_name       text check (length(plan_name) <= 200),
  plan_type       text check (length(plan_type) <= 50),
  status          text check (length(status) <= 50),
  end_date        timestamptz,
  last_event      text not null check (length(last_event) <= 100),
  last_event_at   timestamptz not null default now(),
  uninstalled_at  timestamptz,
  updated_at      timestamptz not null default now()
);
alter table public.zid_market_stores enable row level security;
create policy two_step_required on public.zid_market_stores as restrictive for all to authenticated
  using ((select public.session_mfa_ok())) with check ((select public.session_mfa_ok()));
revoke all on public.zid_market_stores from anon, authenticated;
grant select, insert, update on public.zid_market_stores to service_role;

create table public.zid_pending_installs (
  id                    uuid primary key default gen_random_uuid(),
  token_hash            text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  store_id              text not null check (length(store_id) between 1 and 100),
  store_name            text check (length(store_name) <= 200),
  store_timezone        text check (length(store_timezone) <= 100),
  store_currency        char(3),
  secret_ref            text not null check (secret_ref like 'vault:glio/zid/%'),
  reserved_for          uuid,                    -- the account created from this install (no FK to auth.users, ADR-037)
  created_at            timestamptz not null default now(),
  expires_at            timestamptz not null default now() + interval '7 days',
  claimed_at            timestamptz,
  claimed_workspace_id  uuid references public.workspaces (id) on delete set null
);
create index zid_pending_installs_reserved on public.zid_pending_installs (reserved_for) where claimed_at is null;
alter table public.zid_pending_installs enable row level security;
create policy two_step_required on public.zid_pending_installs as restrictive for all to authenticated
  using ((select public.session_mfa_ok())) with check ((select public.session_mfa_ok()));
revoke all on public.zid_pending_installs from anon, authenticated;
grant select, insert, update, delete on public.zid_pending_installs to service_role;

create table public.workspace_billing (
  workspace_id  uuid primary key references public.workspaces (id) on delete cascade,
  source        text not null check (source in ('zid')),
  zid_store_id  text not null check (length(zid_store_id) between 1 and 100),
  created_at    timestamptz not null default now()
);
-- One workspace paid through Zid per store.
create unique index workspace_billing_store on public.workspace_billing (zid_store_id);
alter table public.workspace_billing enable row level security;
create policy two_step_required on public.workspace_billing as restrictive for all to authenticated
  using ((select public.session_mfa_ok())) with check ((select public.session_mfa_ok()));
create policy workspace_billing_select on public.workspace_billing for select to authenticated
  using (public.is_member(workspace_id));
revoke all on public.workspace_billing from anon, authenticated;
grant select on public.workspace_billing to authenticated;
grant select, insert, delete on public.workspace_billing to service_role;

alter table public.store_credentials add column zid_app text check (zid_app in ('private', 'market'));
update public.store_credentials sc set zid_app = 'private'
  from public.store_connections s
  where s.id = sc.connection_id and s.platform = 'zid' and sc.zid_app is null;
