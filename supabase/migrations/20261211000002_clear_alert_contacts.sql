-- =============================================================================
-- 0037  WhatsApp numbers leave with the role (ADR-072)
--
--   A person's alert settings in a workspace (notification_settings, including
--   their WhatsApp number, ADR-071) are only used while they are an owner or
--   manager there, and they can only see and change them while they are a
--   member. So:
--     leaving the workspace (removed, or the workspace deleted)
--         -> their settings row for it is deleted;
--     becoming anything but owner/manager
--         -> WhatsApp alerts off and the number cleared there.
--   A trigger on memberships, so every path (team page, invitations, account
--   and workspace deletion) is covered. Not callable by users. No new policy.
-- =============================================================================

create or replace function public.clear_alert_contacts() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    delete from public.notification_settings where workspace_id = old.workspace_id and user_id = old.user_id;
    return old;
  end if;
  if old.role in ('owner', 'manager') and new.role not in ('owner', 'manager') then
    update public.notification_settings set alerts_whatsapp = false, whatsapp_number = null
     where workspace_id = new.workspace_id and user_id = new.user_id;
  end if;
  return new;
end $$;
revoke execute on function public.clear_alert_contacts() from public, anon, authenticated;

drop trigger if exists memberships_clear_alert_contacts on public.memberships;
create trigger memberships_clear_alert_contacts after delete or update of role on public.memberships
  for each row execute function public.clear_alert_contacts();
