-- 20261212300100_bounty_award_limits
--
-- award_tester_points is the one way points move, so the limits live here:
--   * a submission is paid once, and at most 2,500 points (the critical tier);
--   * at most 10,000 points a calendar month (UTC) per app, and per tester;
--   * points are spent only while mushi_runtime_config has
--     bounty_redemptions = 'on'. There is no such row by default.
-- Calls for one tester, and for one app, wait for each other, so two at once
-- cannot pass the same balance or limit. Refunds and grants are unchanged.
-- Signature and grants are unchanged.
--
-- Rollback: run 20261010180900_award_tester_points_idempotent_balance.sql again.
set lock_timeout = '3s';

create or replace function public.award_tester_points(
  p_tester_id uuid,
  p_delta_points integer,
  p_reason text,
  p_submission_id uuid default null::uuid,
  p_app_id uuid default null::uuid,
  p_idempotency_key text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  c_report_max constant int := 2500;
  c_month_max  constant int := 10000;
  v_month_start     timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  v_current_balance int;
  v_new_balance     int;
  v_ledger_id       uuid;
begin
  -- App first, then tester, always in this order.
  if p_app_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('bounty-app:' || p_app_id::text, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bounty-tester:' || p_tester_id::text, 0));

  select coalesce(current_points, 0) into v_current_balance from public.tester_balances where tester_id = p_tester_id;
  v_current_balance := coalesce(v_current_balance, 0);

  if exists (select 1 from public.tester_credit_ledger l where l.idempotency_key = p_idempotency_key)
     or (p_reason = 'submission_accepted' and p_submission_id is not null and exists (
           select 1 from public.tester_credit_ledger l
            where l.submission_id = p_submission_id and l.reason = 'submission_accepted')) then
    return jsonb_build_object('ledger_id', null, 'delta_points', p_delta_points,
                              'balance_after', v_current_balance, 'idempotent_skip', true);
  end if;

  if p_reason = 'redemption' and not exists (
       select 1 from public.mushi_runtime_config c where c.key = 'bounty_redemptions' and c.value = 'on') then
    return jsonb_build_object('error', 'redemptions_closed', 'current', v_current_balance);
  end if;

  if p_reason = 'submission_accepted' then
    if p_delta_points > c_report_max then
      return jsonb_build_object('error', 'report_limit', 'limit', c_report_max);
    end if;
    if p_delta_points + coalesce((select sum(l.delta_points) from public.tester_credit_ledger l
         where l.app_id = p_app_id and l.reason = 'submission_accepted' and l.created_at >= v_month_start), 0) > c_month_max then
      return jsonb_build_object('error', 'app_month_limit', 'limit', c_month_max);
    end if;
    if p_delta_points + coalesce((select sum(l.delta_points) from public.tester_credit_ledger l
         where l.tester_id = p_tester_id and l.reason = 'submission_accepted' and l.created_at >= v_month_start), 0) > c_month_max then
      return jsonb_build_object('error', 'tester_month_limit', 'limit', c_month_max);
    end if;
  end if;

  v_new_balance := v_current_balance + p_delta_points;
  if v_new_balance < 0 then
    return jsonb_build_object('error', 'insufficient_balance', 'current', v_current_balance);
  end if;
  insert into public.tester_credit_ledger (tester_id, delta_points, balance_after_points, reason, submission_id, app_id, idempotency_key)
  values (p_tester_id, p_delta_points, v_new_balance, p_reason, p_submission_id, p_app_id, coalesce(p_idempotency_key, gen_random_uuid()::text))
  on conflict (idempotency_key) do nothing
  returning id into v_ledger_id;
  return jsonb_build_object(
    'ledger_id',       v_ledger_id,
    'delta_points',    p_delta_points,
    'balance_after',   case when v_ledger_id is null then v_current_balance else v_new_balance end,
    'idempotent_skip', v_ledger_id is null
  );
end;
$function$;

reset lock_timeout;
