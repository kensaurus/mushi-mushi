-- 20261216231000_reward_payout_budget_claim
--
-- Monthly reward payouts (security pass 2026-12-14):
--
--   * check_payout_budget read the cap with `LIMIT 1` and no ORDER BY, so an
--     organization whose apps set different caps got whichever row Postgres
--     returned first. It now uses the strictest (lowest) cap any app of the
--     organization sets; no cap anywhere still means no cap. It also returned
--     no row at all for an organization with no app settings (the aggregator
--     read that as "within budget"); it now always returns one row.
--   * Spend this month counts payouts PAID this month (paid_at), plus every
--     payout in flight ('processing'), instead of payouts REQUESTED this
--     month: a payout requested last month and paid today counted for nothing.
--   * claim_reward_payout(payout) checks the budget and marks the payout
--     'processing' in one transaction, under a per-organization lock, so two
--     runs cannot both pass the same headroom. A payout over budget is set to
--     'withheld' with reason 'monthly_budget_cap_exceeded'; such a payout is
--     claimable again on a later run once the budget allows (it was never
--     retried before). Anti-fraud withholds are never claimable here.
--
-- Not applied by this PR's author: the lead applies it. Idempotent (create or
-- replace; grants re-run). The aggregator calls claim_reward_payout and treats
-- any error as "do not pay" (the payout keeps its state for the next run), so
-- deploying the function code before this migration pays nothing, safely.
--
-- Rollback: re-run the check_payout_budget body from
-- 20260517005000_reward_disputes_and_fraud.sql and
-- `drop function if exists public.claim_reward_payout(uuid);`.
set lock_timeout = '3s';

create or replace function public.check_payout_budget(
  p_organization_id uuid,
  p_amount_usd      numeric
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with spent as (
    select coalesce(sum(rp.amount_usd), 0) as paid_this_month
      from public.reward_payouts rp
     where rp.organization_id = p_organization_id
       and (rp.status = 'processing'
            or (rp.status = 'paid' and rp.paid_at >= date_trunc('month', now())))
  ),
  budget as (
    select min(ps.rewards_monthly_payout_budget_usd) as cap
      from public.project_settings ps
      join public.projects p on p.id = ps.project_id
     where p.organization_id = p_organization_id
       and ps.rewards_monthly_payout_budget_usd is not null
  )
  select jsonb_build_object(
    'cap', b.cap,
    'paid_this_month', s.paid_this_month,
    'headroom', case when b.cap is null then null else b.cap - s.paid_this_month end,
    'would_exceed', case when b.cap is null then false else (s.paid_this_month + p_amount_usd) > b.cap end,
    'pct_used', case when b.cap is null or b.cap = 0 then null else round(s.paid_this_month * 100.0 / b.cap, 1) end
  )
  from spent s cross join budget b;
$$;

revoke all on function public.check_payout_budget(uuid, numeric) from public, anon, authenticated;
grant execute on function public.check_payout_budget(uuid, numeric) to service_role;

create or replace function public.claim_reward_payout(p_payout_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_budget_reason constant text := 'monthly_budget_cap_exceeded';
  v_org    uuid;
  v_row    public.reward_payouts%rowtype;
  v_budget jsonb;
begin
  select rp.organization_id into v_org from public.reward_payouts rp where rp.id = p_payout_id;
  if v_org is null then
    return jsonb_build_object('claimed', false, 'reason', 'not_found');
  end if;
  -- One organization's payouts are claimed one at a time, so the budget read
  -- below always sees the payouts claimed before it.
  perform pg_advisory_xact_lock(hashtextextended('reward-payout-org:' || v_org::text, 0));

  select * into v_row from public.reward_payouts rp where rp.id = p_payout_id for update;
  if not found then
    return jsonb_build_object('claimed', false, 'reason', 'not_found');
  end if;
  if not (v_row.status = 'pending' or (v_row.status = 'withheld' and coalesce(v_row.withheld_reason, '') = c_budget_reason)) then
    return jsonb_build_object('claimed', false, 'reason', 'not_claimable', 'status', v_row.status);
  end if;

  v_budget := public.check_payout_budget(v_org, v_row.amount_usd);
  if v_budget is null or coalesce((v_budget ->> 'would_exceed')::boolean, true) then
    update public.reward_payouts
       set status = 'withheld', withheld_reason = c_budget_reason
     where id = p_payout_id;
    return jsonb_build_object('claimed', false, 'withheld', true, 'reason', c_budget_reason,
                              'pct_used', v_budget -> 'pct_used');
  end if;

  update public.reward_payouts
     set status = 'processing', processing_started_at = now(), withheld_reason = null
   where id = p_payout_id;
  return jsonb_build_object('claimed', true);
end;
$$;

revoke all on function public.claim_reward_payout(uuid) from public, anon, authenticated;
grant execute on function public.claim_reward_payout(uuid) to service_role;

comment on function public.check_payout_budget(uuid, numeric) is
  'Rewards: {cap, paid_this_month, headroom, would_exceed, pct_used} for an organization. Cap = the lowest rewards_monthly_payout_budget_usd any of its apps sets (none = no cap); spend = paid this calendar month plus in flight.';
comment on function public.claim_reward_payout(uuid) is
  'Rewards: under a per-organization lock, marks a pending (or budget-withheld) payout processing when the monthly budget allows, else withholds it with reason monthly_budget_cap_exceeded. Returns {claimed, withheld?, reason?}.';

reset lock_timeout;
