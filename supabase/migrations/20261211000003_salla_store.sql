-- =============================================================================
-- 0038  Store sales (Salla, ADR-073): a second store platform, still ONE store per client
--
--   store_connections  platform may now be 'zid' or 'salla'. A client has at most one
--                      store, whatever the platform (was: one per client AND platform).
--   Nothing else changes: store_credentials / store_payloads / store_sales_daily are
--   platform-neutral, keep their RLS, and Salla tokens live in Vault (vault:glio/salla/…).
--
--   Applied to production by hand in the SQL editor on 2026-12-10, before this file was
--   committed (RUNBOOK migration log). Production already had unique (client_id) and no
--   unique (client_id, platform), so the client constraint is guarded to work on both.
-- =============================================================================

alter table public.store_connections drop constraint store_connections_platform_check;
alter table public.store_connections add constraint store_connections_platform_check
  check (platform in ('zid', 'salla'));

-- Repo schema had unique (client_id, platform); production already has unique (client_id).
alter table public.store_connections drop constraint if exists store_connections_client_id_platform_key;
do $$ begin
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.store_connections'::regclass and conname = 'store_connections_client_id_key') then
    alter table public.store_connections add constraint store_connections_client_id_key unique (client_id);
  end if;
end $$;
