-- =============================================================================
-- 0025  Google Ads (reporting): the account picker also serves Google Ads (ADR-048)
--
--   pending_ad_connections.platform may be 'google_ads' as well (one Google login
--   can reach many accounts, directly or through manager accounts: the owner
--   chooses). ad_accounts, metric_daily and the sync tables already allow
--   'google_ads' (migrations 0001/0003). Google tokens: Vault only; GLIO keeps the
--   refresh token and mints one-hour access tokens per sync. Read-only.
-- =============================================================================

alter table public.pending_ad_connections drop constraint pending_ad_connections_platform_check;
alter table public.pending_ad_connections add constraint pending_ad_connections_platform_check
  check (platform in ('tiktok', 'snapchat', 'meta', 'google_ads'));
