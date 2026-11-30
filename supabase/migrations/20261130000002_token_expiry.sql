-- =============================================================================
-- 0024  Ad platform token expiry: remember it, warn before it (ADR-047)
--
--   ad_account_credentials.expires_at (since 0001, unused until now) holds when
--   the platform says the token stops working (Meta: from debug_token; null =
--   no time-based expiry). expiry_notified_at: owners/managers were emailed
--   about it (once per token; a reconnect clears it).
--   pending_ad_connections.token_expires_at carries the expiry while the owner
--   chooses accounts. Both tables stay server-only (no new policies or grants).
-- =============================================================================

alter table public.ad_account_credentials add column if not exists expiry_notified_at timestamptz;
alter table public.pending_ad_connections add column if not exists token_expires_at timestamptz;
