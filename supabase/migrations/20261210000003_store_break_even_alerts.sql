-- =============================================================================
-- 0032  Overall ROAS below break-even (ADR-066)
--
--   client_alerts  one more store kind:
--                    store_below_break_even  for a client with a gross margin
--                                            and a connected store: over the
--                                            last 3 days, store net sales /
--                                            ad spend on all channels was below
--                                            break-even (100 / margin%) on each
--                                            day and in total, with at least 300
--                                            spent in the store's currency.
--                  Only the kind check changes; RLS unchanged.
-- =============================================================================

alter table public.client_alerts drop constraint client_alerts_kind_check;
alter table public.client_alerts add constraint client_alerts_kind_check check (
  (ad_account_id is not null and store_connection_id is null
     and kind in ('sync_failing', 'delivery_stopped', 'spend_spike', 'below_break_even'))
  or (store_connection_id is not null and ad_account_id is null
     and kind in ('store_sync_failing', 'orders_stopped', 'store_below_break_even'))
);
