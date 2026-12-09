-- =============================================================================
-- 0031  Below break-even alerts (ADR-065)
--
--   client_alerts  one more ad-account kind:
--                    below_break_even  for a client with a gross margin: over
--                                      the last 3 days the account's ROAS (its
--                                      reported purchase value / spend) was
--                                      below break-even (100 / margin%) on
--                                      each day and in total, with at least
--                                      300 spent in its currency.
--                  Only the kind check changes; RLS unchanged.
-- =============================================================================

alter table public.client_alerts drop constraint client_alerts_kind_check;
alter table public.client_alerts add constraint client_alerts_kind_check check (
  (ad_account_id is not null and store_connection_id is null
     and kind in ('sync_failing', 'delivery_stopped', 'spend_spike', 'below_break_even'))
  or (store_connection_id is not null and ad_account_id is null
     and kind in ('store_sync_failing', 'orders_stopped'))
);
