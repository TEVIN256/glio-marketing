-- =============================================================================
-- 0023  Meta (reporting): the account picker also serves Meta (ADR-046)
--
--   pending_ad_connections.platform may be 'meta' as well (a client business can
--   assign several ad accounts to GLIO: the owner chooses, ADR-032). ad_accounts,
--   metric_daily and the sync tables already allow 'meta' (migrations 0001/0003).
--   Meta tokens: Vault only, as for TikTok and Snapchat. GLIO keeps a Facebook
--   Login for Business system-user token (doesn't expire; the client removes it in
--   Business settings → Connected apps). Read-only: no approval kinds for Meta.
-- =============================================================================

alter table public.pending_ad_connections drop constraint pending_ad_connections_platform_check;
alter table public.pending_ad_connections add constraint pending_ad_connections_platform_check
  check (platform in ('tiktok', 'snapchat', 'meta'));
