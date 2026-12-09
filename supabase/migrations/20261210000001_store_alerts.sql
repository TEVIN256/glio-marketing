-- =============================================================================
-- 0030  Store alerts (ADR-064)
--
--   client_alerts  can now also be about a connected store (Zid), not only an
--                  ad account. Exactly one of ad_account_id / store_connection_id
--                  is set, and the kind matches it:
--                    ad account: sync_failing, delivery_stopped, spend_spike
--                    store:      store_sync_failing  the store's sales haven't
--                                                    refreshed (error, sign-in
--                                                    lost, or over 36 hours old)
--                                orders_stopped      orders every day of the 7
--                                                    before (at least 35), and
--                                                    none on the day
--                  One row per store, kind and day. Disconnecting the store (or
--                  deleting the client/workspace) deletes its alerts.
--                  RLS unchanged: the GLIO team reads, only the server writes.
-- =============================================================================

alter table public.client_alerts alter column ad_account_id drop not null;
alter table public.client_alerts add column store_connection_id uuid;
alter table public.client_alerts add constraint client_alerts_store_fkey
  foreign key (workspace_id, client_id, store_connection_id)
  references public.store_connections (workspace_id, client_id, id) on delete cascade;
alter table public.client_alerts add constraint client_alerts_store_kind_date_key unique (store_connection_id, kind, date);
alter table public.client_alerts drop constraint client_alerts_kind_check;
alter table public.client_alerts add constraint client_alerts_kind_check check (
  (ad_account_id is not null and store_connection_id is null
     and kind in ('sync_failing', 'delivery_stopped', 'spend_spike'))
  or (store_connection_id is not null and ad_account_id is null
     and kind in ('store_sync_failing', 'orders_stopped'))
);
