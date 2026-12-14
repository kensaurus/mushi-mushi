-- 20261216233500_tester_gift_card_limits_on_release
--
-- Completion review 2026-12-14. Migration 20261216230000 checks the gift-card
-- yearly cap and the identity-check threshold BEFORE INSERT only. A withheld
-- redemption is released by POST /v1/admin/tester-redemptions/:id/approve with
-- an UPDATE (withheld -> pending), so it skipped both limits: a tester over
-- the cap, or without a cleared identity check, could still be paid.
--
-- Now the same trigger also fires BEFORE UPDATE OF status, and checks a row
-- whenever it ENTERS the counted set (pending, processing, complete) from any
-- other status (withheld, failed, ...). A move inside the set (pending ->
-- processing -> complete) is not checked again: that money was already
-- counted. The year's sum leaves the row itself out (r.id <> new.id), so a row
-- is never counted twice. Same per-tester advisory lock, same numbers, same
-- errors (check_violation 23514, gift_card_annual_cap_exceeded or
-- gift_card_kyc_required); the approve route maps them to 402 and the
-- redemption stays withheld.
--
-- Idempotent: create or replace the function, drop and re-create the trigger.
--
-- Rollback (back to insert-only, 20261216230000):
--   drop trigger if exists tester_redemptions_gift_card_limits on public.tester_redemptions;
--   create trigger tester_redemptions_gift_card_limits before insert on public.tester_redemptions
--     for each row execute function private.tester_redemptions_gift_card_limits();
--   (and re-run 20261216230000's function body)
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
     or new.status not in ('pending', 'sending', 'processing', 'complete') then
    return new;
  end if;

  -- An update is checked only when the row enters the counted set. 'sending' (the Tremendous
  -- worker's claim) is in the set: an order in flight counts toward the cap, and its later
  -- processing/complete write is never refused after the card was sent.
  if tg_op = 'UPDATE' and old.status in ('pending', 'sending', 'processing', 'complete') then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bounty-tester:' || new.tester_id::text, 0));

  v_year_start := date_trunc('year', coalesce(new.requested_at, now()) at time zone 'utc') at time zone 'utc';

  select coalesce(sum(r.face_value_usd), 0) into v_ytd
    from public.tester_redemptions r
   where r.tester_id = new.tester_id
     and r.id is distinct from new.id
     and r.kind = 'gift_card'
     and r.status in ('pending', 'sending', 'processing', 'complete')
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
  before insert or update of status on public.tester_redemptions
  for each row execute function private.tester_redemptions_gift_card_limits();

reset lock_timeout;
