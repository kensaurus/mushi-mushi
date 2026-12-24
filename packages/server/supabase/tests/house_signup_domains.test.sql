-- House and reserved mail domains are not outside sign-ups (migration 20261225110000).
-- Run manually with a local Supabase DB after migrations:
--   supabase db reset && psql "$DATABASE_URL" -f packages/server/supabase/tests/house_signup_domains.test.sql
--
-- Three accounts sign up in the same week: one on a reserved domain, one on a
-- domain the instance names as its own, one on an ordinary domain. The counts go
-- up by one, and no operator_users row appears.

BEGIN;

DO $$
DECLARE
  v_house   uuid := gen_random_uuid();
  v_own     uuid := gen_random_uuid();
  v_outside uuid := gen_random_uuid();
  v_week_before int;
  v_week_after  int;
  v_day_before  int;
  v_day_after   int;
BEGIN
  -- Reserved names count nowhere, whatever the setting says.
  UPDATE public.mushi_runtime_config SET value = '' WHERE key = 'house_mail_domains';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the setting house_mail_domains must exist';
  END IF;
  IF NOT (public.is_house_signup_domain('A@Example.com')
      AND public.is_house_signup_domain('a@sub.example.org')
      AND public.is_house_signup_domain('a@x.test')
      AND public.is_house_signup_domain('a@localhost')) THEN
    RAISE EXCEPTION 'reserved domains must match on every instance';
  END IF;
  IF public.is_house_signup_domain('a@our-house.dev') THEN
    RAISE EXCEPTION 'with an empty setting no ordinary domain is the house';
  END IF;

  -- The instance names its own domains.
  UPDATE public.mushi_runtime_config
     SET value = 'Our-House.dev,  second-house.io' WHERE key = 'house_mail_domains';
  IF NOT (public.is_house_signup_domain('a@our-house.dev')
      AND public.is_house_signup_domain('a@mail.our-house.dev')
      AND public.is_house_signup_domain('a@second-house.io')) THEN
    RAISE EXCEPTION 'the instance''s own domains and their subdomains must match';
  END IF;
  IF public.is_house_signup_domain('a@notour-house.dev')
      OR public.is_house_signup_domain('a@our-house.dev.evil.com')
      OR public.is_house_signup_domain('a@notexample.com')
      OR public.is_house_signup_domain('a@example.com.br')
      OR public.is_house_signup_domain('a@test.com')
      OR public.is_house_signup_domain('a@contest')
      OR public.is_house_signup_domain('')
      OR public.is_house_signup_domain(NULL) THEN
    RAISE EXCEPTION 'an ordinary, empty or missing address must not match';
  END IF;

  SELECT (public.company_funnel_weekly(1) -> 'weeks' -> 0 ->> 'signups')::int INTO v_week_before;
  SELECT (public.gtm_daily_scorecard(1) -> 'days' -> 0 ->> 'signups')::int INTO v_day_before;

  INSERT INTO auth.users(id, email, created_at) VALUES
    (v_house, 'builder@example.com', now()),
    (v_own, 'builder@our-house.dev', now()),
    (v_outside, 'builder@house-domain-check.dev', now());

  SELECT (public.company_funnel_weekly(1) -> 'weeks' -> 0 ->> 'signups')::int INTO v_week_after;
  SELECT (public.gtm_daily_scorecard(1) -> 'days' -> 0 ->> 'signups')::int INTO v_day_after;

  IF v_week_after - v_week_before <> 1 THEN
    RAISE EXCEPTION 'weekly sign-ups must rise by 1, rose by %', v_week_after - v_week_before;
  END IF;
  IF v_day_after - v_day_before <> 1 THEN
    RAISE EXCEPTION 'daily sign-ups must rise by 1, rose by %', v_day_after - v_day_before;
  END IF;
  IF EXISTS (SELECT 1 FROM public.operator_users WHERE user_id IN (v_house, v_own)) THEN
    RAISE EXCEPTION 'the rule is read when counting and must add no row';
  END IF;

  IF has_function_privilege('authenticated', 'public.is_house_signup_domain(text)', 'execute') THEN
    RAISE EXCEPTION 'the rule is service role only';
  END IF;
END;
$$;

ROLLBACK;
