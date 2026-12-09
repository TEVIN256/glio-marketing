-- =============================================================================
-- 0034  Orders dropped alert (ADR-068)
--
--   client_alerts          one more store kind:
--                            orders_dropped  orders every day of the 7 before
--                                            (at least 70 in all), and on the
--                                            day some, but at most a quarter of
--                                            the daily average.
--   client_alert_settings  the kind can be switched off per client.
--   Only the two kind checks change; RLS unchanged.
-- =============================================================================

alter table public.client_alerts drop constraint client_alerts_kind_check;
alter table public.client_alerts add constraint client_alerts_kind_check check (
  (ad_account_id is not null and store_connection_id is null
     and kind in ('sync_failing', 'delivery_stopped', 'spend_spike', 'below_break_even'))
  or (store_connection_id is not null and ad_account_id is null
     and kind in ('store_sync_failing', 'orders_stopped', 'orders_dropped', 'store_below_break_even'))
);

alter table public.client_alert_settings drop constraint client_alert_settings_disabled_kinds_check;
alter table public.client_alert_settings add constraint client_alert_settings_disabled_kinds_check check (disabled_kinds <@ array[
  'sync_failing', 'delivery_stopped', 'spend_spike', 'below_break_even',
  'store_sync_failing', 'orders_stopped', 'orders_dropped', 'store_below_break_even']::text[]);
