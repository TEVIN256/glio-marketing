-- =============================================================================
-- 0026  Client onboarding checklist (ADR-049) - GLIO team only
--
--   client_onboarding  one row per client being onboarded: the template (zid,
--                      salla, custom site, app), the store URL, when it started,
--                      when it was marked complete, and what the last website
--                      scan found (tag ids only, never page content).
--   onboarding_items   one row per checklist item (GA4, Google Ads, TikTok, ...):
--                      status, who it waits on, whether it blocks launch, the
--                      account/container id, a note, and what an automatic check
--                      saw (status_source 'auto').
--
--   Staff only: owners/managers/analysts read; owners/managers write. Client
--   viewers see nothing (the owner's choice: the checklist is internal).
--   Deleting the client (or the onboarding) deletes its items.
-- =============================================================================

create table public.client_onboarding (
  client_id     uuid primary key,
  workspace_id  uuid not null,
  template      text not null check (template in ('zid', 'salla', 'custom', 'app')),
  store_url     text check (store_url is null or (store_url ~ '^https://[^[:space:]]+$' and char_length(store_url) <= 500)),
  started_by    uuid references auth.users (id) on delete set null,
  started_at    timestamptz not null default now(),
  completed_at  timestamptz,
  last_scan_at  timestamptz,
  last_scan     jsonb check (last_scan is null or jsonb_typeof(last_scan) = 'object'),
  foreign key (workspace_id, client_id) references public.clients (workspace_id, id) on delete cascade
);

create table public.onboarding_items (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null,
  client_id      uuid not null references public.client_onboarding (client_id) on delete cascade,
  item_key       text not null check (item_key ~ '^[a-z0-9_]{2,40}$'),
  position       smallint not null default 0,
  status         text not null default 'not_started'
                   check (status in ('not_started', 'configured', 'verified', 'blocked', 'out_of_scope')),
  waiting_on     text not null default 'glio' check (waiting_on in ('glio', 'client', 'developer', 'ads_team')),
  blocks_launch  boolean not null default true,
  reference      text check (char_length(reference) <= 200),
  note           text check (char_length(note) <= 1000),
  evidence       text check (char_length(evidence) <= 500),
  status_source  text not null default 'manual' check (status_source in ('manual', 'auto')),
  updated_by     uuid references auth.users (id) on delete set null,
  updated_at     timestamptz not null default now(),
  unique (client_id, item_key),
  foreign key (workspace_id, client_id) references public.clients (workspace_id, id) on delete cascade
);
create index onboarding_items_workspace_idx on public.onboarding_items (workspace_id, status);

do $$
declare t text;
begin
  foreach t in array array['client_onboarding', 'onboarding_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.has_ws_role(workspace_id, array[''owner'', ''manager'', ''analyst'']))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.has_ws_role(workspace_id, array[''owner'', ''manager'']))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.has_ws_role(workspace_id, array[''owner'', ''manager''])) with check (public.has_ws_role(workspace_id, array[''owner'', ''manager'']))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.has_ws_role(workspace_id, array[''owner'', ''manager'']))', t || '_delete', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
