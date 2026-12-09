-- =============================================================================
-- 0036  Daily alerts on WhatsApp (ADR-071)
--
--   notification_settings  per person and workspace:
--                            alerts_whatsapp   also send the daily alerts on
--                                              WhatsApp (default off)
--                            whatsapp_number   where to (international format,
--                                              e.g. +9665XXXXXXXX); kept only
--                                              while WhatsApp alerts are on
--                            whatsapp_test_at  when the last test message was
--                                              sent (one a minute); only the
--                                              server sets it
--                          People still edit only their own row (RLS
--                          unchanged); they can now update only the setting
--                          columns, not whatsapp_test_at.
--   client_alert_deliveries  channel ('email' or 'whatsapp'): an alert is
--                          recorded once per person and channel.
--   No new table, no new policy.
-- =============================================================================

alter table public.notification_settings
  add column if not exists alerts_whatsapp boolean not null default false,
  add column if not exists whatsapp_number text,
  add column if not exists whatsapp_test_at timestamptz;
alter table public.notification_settings add constraint notification_settings_whatsapp_number_check
  check (whatsapp_number is null or whatsapp_number ~ '^\+[1-9][0-9]{7,14}$');
alter table public.notification_settings add constraint notification_settings_whatsapp_on_check
  check (not alerts_whatsapp or whatsapp_number is not null);

revoke update on public.notification_settings from authenticated;
-- workspace_id and user_id too: the app saves with an upsert, which sets every column it sends (RLS still pins
-- both to the person's own row in a workspace they belong to).
grant update (workspace_id, user_id, approvals_email, alerts_email, alerts_whatsapp, whatsapp_number, updated_at)
  on public.notification_settings to authenticated;
grant update (whatsapp_test_at) on public.notification_settings to service_role;

alter table public.client_alert_deliveries
  add column if not exists channel text not null default 'email' check (channel in ('email', 'whatsapp'));
alter table public.client_alert_deliveries drop constraint client_alert_deliveries_pkey;
alter table public.client_alert_deliveries add primary key (alert_id, user_id, channel);
