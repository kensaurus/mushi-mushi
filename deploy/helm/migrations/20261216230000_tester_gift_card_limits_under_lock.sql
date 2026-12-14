-- 20261216230000_tester_gift_card_limits_under_lock
--
-- Security pass 2026-12-14. POST /v1/tester/wallet/redeem read a tester's
-- gift-card total for the year, then inserted the redemption, with no lock
-- between the two, so two redemptions at once could both pass the yearly cap
-- (and the identity-check threshold).
--
-- Now a BEFORE INSERT trigger on tester_redemptions checks both limits for a
-- gift card, holding the same per-tester advisory lock award_tester_points
-- takes ('bounty-tester:' || tester id). The lock is held until the insert's
-- transaction ends, and each statement in the function reads a fresh
-- snapshot, so a second insert waits for the first and then counts it.
--
--   * cap: pending + processing + complete gift cards of the row's UTC year,
--     plus this one, may not pass c_annual_cap_usd;
--   * identity: from c_kyc_threshold_usd on, tester_kyc.withholding_status
--     must be 'cleared'.
-- Both numbers equal KYC_ANNUAL_CAP_USD / KYC_THRESHOLD_USD in
-- _shared/tester-marketplace-helpers.ts (a test keeps them equal). A refusal
-- raises check_violation (23514) with the message gift_card_annual_cap_exceeded
-- or gift_card_kyc_required; the route maps both to 402 and gives the points
-- back. The route's own pre-check stays as the fast path.
--
-- Rollback:
--   drop trigger if exists tester_redemptions_gift_card_limits on public.tester_redemptions;
--   drop function if exists private.tester_redemptions_gift_card_limits();
set lock_timeout = '3s';

create schema if not exists private;

create or replace function private.tester_redemptions_gift_card_limits()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  c_annual_cap_usd    constant numeric := 599;
  c_kyc_threshold_usd constant numeric := 400;
  v_year_start timestamptz;
  v_ytd        numeric;
begin
  if new.kind is distinct from 'gift_card'
     or new.face_value_usd is null
     or new.status not in ('pending', 'processing', 'complete') then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bounty-tester:' || new.tester_id::text, 0));

  v_year_start := date_trunc('year', coalesce(new.requested_at, now()) at time zone 'utc') at time zone 'utc';

  select coalesce(sum(r.face_value_usd), 0) into v_ytd
    from public.tester_redemptions r
   where r.tester_id = new.tester_id
     and r.kind = 'gift_card'
     and r.status in ('pending', 'processing', 'complete')
     and r.requested_at >= v_year_start
     and r.requested_at < v_year_start + interval '1 year';

  if v_ytd + new.face_value_usd > c_annual_cap_usd then
    raise exception 'gift_card_annual_cap_exceeded'
      using errcode = '23514',
            detail = format('Gift cards are capped at %s USD a calendar year.', c_annual_cap_usd);
  end if;

  if v_ytd + new.face_value_usd >= c_kyc_threshold_usd and not exists (
       select 1 from public.tester_kyc k
        where k.tester_id = new.tester_id and k.withholding_status = 'cleared') then
    raise exception 'gift_card_kyc_required'
      using errcode = '23514',
            detail = 'Identity verification is required before more gift cards.';
  end if;

  return new;
end;
$function$;

revoke all on function private.tester_redemptions_gift_card_limits() from public;

drop trigger if exists tester_redemptions_gift_card_limits on public.tester_redemptions;
create trigger tester_redemptions_gift_card_limits
  before insert on public.tester_redemptions
  for each row execute function private.tester_redemptions_gift_card_limits();

reset lock_timeout;
