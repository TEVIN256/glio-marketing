-- =============================================================================
-- 0022  Approval requests can change an ad group's daily budget (ADR-045)
--
--   kind 'adgroup.budget' with target_type 'adgroup' (target_id = the ad
--   group's id; payload.campaign_id = its campaign). Executed only by the
--   approval executor, which schedules the new daily budget from the next day
--   (TikTok /adgroup/budget/update/ scheduled_budget). Same budget format
--   check as campaign.budget. Nothing else changes.
-- =============================================================================

alter table public.approval_requests drop constraint approval_requests_kind_check;
alter table public.approval_requests add constraint approval_requests_kind_check
  check (kind in ('campaign.launch', 'campaign.pause', 'campaign.enable', 'campaign.budget', 'adgroup.budget'));

alter table public.approval_requests drop constraint approval_requests_target_type_check;
alter table public.approval_requests add constraint approval_requests_target_type_check
  check (target_type in ('campaign', 'adgroup'));

alter table public.approval_requests drop constraint approval_requests_target_check;
alter table public.approval_requests add constraint approval_requests_target_check
  check (kind = 'campaign.launch'
         or (kind like 'campaign.%' and ad_account_id is not null and target_type = 'campaign' and target_id is not null)
         or (kind = 'adgroup.budget' and ad_account_id is not null and target_type = 'adgroup' and target_id is not null
             and (payload ->> 'campaign_id') is not null));

alter table public.approval_requests drop constraint approval_requests_budget_check;
alter table public.approval_requests add constraint approval_requests_budget_check
  check (kind not in ('campaign.budget', 'adgroup.budget') or (payload ->> 'budget_minor') ~ '^[1-9][0-9]{0,15}$');
