-- 20261218290000_redemption_switch_and_gift_card_budget
--
-- Tester payouts (ADR 0146, Proposed; lead, 2026-12-17, on the owner's review r5 and audits2's read):
--
--   1. Opening redemption (mushi_runtime_config.bounty_redemptions = 'on') pays real money. The console
--      route PUT /v1/admin/rewards/redemptions opens it only after a fresh authenticator check bound to
--      that change, and writes a verified mark (setting_marks, key 'bounty_redemptions') first. This
--      trigger refuses 'on' unless such a mark, by a person, was written in the last five minutes and rests
--      on that person's own proof, claimed in the last five minutes for exactly this change (purpose
--      setting_loosen, item bounty_redemptions:<scope>:false>true). Reusing another decision's proof, or a
--      hand-written UPDATE or INSERT, cannot open it. Closing it is never refused.
--
--      To lift this on purpose: a person writes a migration that drops the trigger
--      mushi_runtime_config_redemption_guard (and says why in its header). Nothing else turns it off.
--
--   2. No budget, no gift card. check_marketplace_budget read a cap of 0 as unlimited, while the column
--      says 0 means no budget. A cap of 0 (or no settings row) now always "would exceed", and the answer
--      carries `closed`. The redeem route and the gift-card worker refuse on it (and on an app they cannot
--      tell), whatever the switch says.
--
-- Additive: one function and trigger, one function body. Signature and grants of
-- check_marketplace_budget are unchanged.
--
-- Rollback: drop trigger mushi_runtime_config_redemption_guard on public.mushi_runtime_config;
--           drop function public.mushi_runtime_config_redemption_guard();
--           run 20260523005000_marketplace_entitlements.sql's check_marketplace_budget again.
set lock_timeout = '3s';

create or replace function public.mushi_runtime_config_redemption_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.key = 'bounty_redemptions' and new.value = 'on'
     and (tg_op = 'INSERT' or old.key is distinct from new.key or old.value is distinct from 'on') then
    -- The mark must rest on a fresh authenticator check by the same person, claimed for exactly this
    -- change (setting-marks.ts changeItem): a mark that reuses another decision's proof is refused.
    if not exists (
      select 1 from public.setting_marks m
        join public.person_proofs p on p.id = m.proof_id
       where m.key = 'bounty_redemptions'
         and m.to_value = 'true'::jsonb
         and not m.by_agent
         and m.set_at > now() - interval '5 minutes'
         and p.user_id = m.set_by
         and p.purpose = 'setting_loosen'
         and p.created_at > now() - interval '5 minutes'
         and exists (select 1 from jsonb_array_elements_text(p.items) i where i like 'bounty\_redemptions:%:false>true')
    ) then
      raise exception 'Opening tester redemption needs a person''s authenticator check in the console (ADR 0146).'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.mushi_runtime_config_redemption_guard() from public, anon, authenticated;

drop trigger if exists mushi_runtime_config_redemption_guard on public.mushi_runtime_config;
create trigger mushi_runtime_config_redemption_guard
  before insert or update on public.mushi_runtime_config
  for each row execute function public.mushi_runtime_config_redemption_guard();

comment on function public.mushi_runtime_config_redemption_guard() is
  'ADR 0146: bounty_redemptions = on only after a person''s verified mark in the last five minutes (the console route writes it). Lift by dropping the trigger in a migration.';

create or replace function public.check_marketplace_budget(
  p_project_id uuid,
  p_requested_amount_usd numeric
)
returns jsonb
language sql
stable
security definer
set search_path = public, private
as $$
  with settings as (
    select coalesce((select marketplace_monthly_budget_usd from public.project_settings where project_id = p_project_id), 0) as cap
  ),
  spent as (
    select coalesce(sum(tr.face_value_usd), 0) as paid_this_month
      from public.tester_redemptions tr
      join public.tester_app_subscriptions tas on tas.tester_id = tr.tester_id
      join public.published_apps pa on pa.id = tas.app_id and pa.project_id = p_project_id
     where tr.kind = 'gift_card'
       and tr.status in ('complete', 'processing', 'pending')
       and tr.requested_at >= date_trunc('month', now())
  )
  select jsonb_build_object(
    'cap',             s.cap,
    'closed',          s.cap <= 0,
    'paid_this_month', sp.paid_this_month,
    'headroom',        greatest(0, s.cap - sp.paid_this_month),
    'would_exceed',    s.cap <= 0 or (sp.paid_this_month + p_requested_amount_usd) > s.cap,
    'pct_used',        case when s.cap > 0 then round((sp.paid_this_month / s.cap) * 100, 1) else 0 end
  )
  from settings s, spent sp;
$$;

comment on function public.check_marketplace_budget(uuid, numeric) is
  'Budget stats for the active month for a project. A cap of 0 (or no settings row) is no budget: closed, '
  'and every amount would exceed it (ADR 0146). Otherwise would_exceed when this amount passes the cap.';
