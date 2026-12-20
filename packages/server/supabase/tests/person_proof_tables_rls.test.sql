-- Person-proof tables: RLS on, one service_role policy, no client access
-- (migration 20261220100000, Supabase advisor rls_enabled_no_policy).
-- Run after migrations, as a superuser:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/person_proof_tables_rls.test.sql
--
-- 1. Each of the five tables has RLS enabled and exactly one policy, for service_role only.
-- 2. This transaction grants anon and authenticated SELECT (rolled back with it). Each role
--    then runs under its own JWT claims and sees 0 rows. A privilege error fails the test.
-- 3. service_role sees the seeded row in each table, selected by that row's primary key.

BEGIN;

-- Seeding skips the foreign keys to auth.users, projects, fix_attempts and person_proofs.
SET LOCAL session_replication_role = replica;

INSERT INTO public.person_proofs (id, user_id, method, amr_at, purpose)
VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1',
        'totp', now(), 'rls_test');

INSERT INTO public.person_factor_trust (factor_id, user_id, factor_type, factor_created_at)
VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000b1',
        'totp', now());

INSERT INTO public.person_proof_uses (proof_id, item)
VALUES ('00000000-0000-4000-8000-0000000000a1', 'rls_test_item');

INSERT INTO public.fix_hold_decisions (fix_attempt_id, project_id, outcome, decided_by)
VALUES ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000e1',
        'fine', '00000000-0000-4000-8000-0000000000b1');

INSERT INTO public.fix_verified_reads (fix_attempt_id, project_id, head_sha, proof_id, user_id, via)
VALUES ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000e1',
        'rlstesthead', '00000000-0000-4000-8000-0000000000a1',
        '00000000-0000-4000-8000-0000000000b1', 'merge');

SET LOCAL session_replication_role = origin;

DO $check$
DECLARE
  t text;
  n integer;
  roles_of_policy name[];
BEGIN
  FOREACH t IN ARRAY ARRAY['fix_hold_decisions', 'fix_verified_reads', 'person_factor_trust',
                           'person_proof_uses', 'person_proofs'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t)) THEN
      RAISE EXCEPTION 'FAIL 1a: RLS is off on %', t;
    END IF;
    SELECT count(*) INTO n FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    IF n <> 1 THEN
      RAISE EXCEPTION 'FAIL 1b: % has % policies, expected 1', t, n;
    END IF;
    SELECT roles INTO roles_of_policy FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    IF roles_of_policy <> ARRAY['service_role']::name[] THEN
      RAISE EXCEPTION 'FAIL 1c: the policy on % is for %, expected service_role only', t, roles_of_policy;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS 1: five tables have RLS on and one service_role-only policy';
END
$check$;

-- Revoked client grants would make a SELECT fail before RLS runs. Grant SELECT here so the
-- counts below are row filtering. ROLLBACK drops the grants.
GRANT SELECT ON
  public.fix_hold_decisions,
  public.fix_verified_reads,
  public.person_factor_trust,
  public.person_proof_uses,
  public.person_proofs
TO anon, authenticated;

-- Anonymous request: role anon, no user id. Authenticated claims are set later.
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'anon', true);

SET LOCAL ROLE anon;
DO $check$
DECLARE
  t text;
  n integer;
  claims jsonb := current_setting('request.jwt.claims', true)::jsonb;
BEGIN
  IF current_user <> 'anon'
     OR claims ->> 'role' IS DISTINCT FROM 'anon'
     OR coalesce(claims ->> 'sub', '') <> ''
     OR coalesce(current_setting('request.jwt.claim.sub', true), '') <> ''
     OR current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'anon' THEN
    RAISE EXCEPTION 'FAIL 2a: not an anonymous request (user %, claims %, sub %)',
      current_user, claims, current_setting('request.jwt.claim.sub', true);
  END IF;
  FOREACH t IN ARRAY ARRAY['fix_hold_decisions', 'fix_verified_reads', 'person_factor_trust',
                           'person_proof_uses', 'person_proofs'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    IF n <> 0 THEN
      RAISE EXCEPTION 'FAIL 2a: anon sees % rows in %', n, t;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS 2a: anon sees 0 rows in each table';
END
$check$;
RESET ROLE;

SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000000b1","role":"authenticated"}', true);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000b1', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SET LOCAL ROLE authenticated;
DO $check$
DECLARE
  t text;
  n integer;
  claims jsonb := current_setting('request.jwt.claims', true)::jsonb;
BEGIN
  IF current_user <> 'authenticated'
     OR claims ->> 'role' IS DISTINCT FROM 'authenticated'
     OR claims ->> 'sub' IS DISTINCT FROM '00000000-0000-4000-8000-0000000000b1'
     OR current_setting('request.jwt.claim.sub', true) IS DISTINCT FROM '00000000-0000-4000-8000-0000000000b1'
     OR current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'FAIL 2b: not the seeded authenticated user (user %, claims %, sub %)',
      current_user, claims, current_setting('request.jwt.claim.sub', true);
  END IF;
  FOREACH t IN ARRAY ARRAY['fix_hold_decisions', 'fix_verified_reads', 'person_factor_trust',
                           'person_proof_uses', 'person_proofs'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    IF n <> 0 THEN
      RAISE EXCEPTION 'FAIL 2b: authenticated sees % rows in %', n, t;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS 2b: authenticated sees 0 rows in each table';
END
$check$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $check$
DECLARE
  t text;
  n integer;
  pred text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fix_hold_decisions', 'fix_verified_reads', 'person_factor_trust',
                           'person_proof_uses', 'person_proofs'] LOOP
    pred := CASE t
      WHEN 'fix_hold_decisions' THEN
        format('fix_attempt_id = %L::uuid', '00000000-0000-4000-8000-0000000000d1')
      WHEN 'fix_verified_reads' THEN
        format('fix_attempt_id = %L::uuid AND head_sha = %L AND proof_id = %L::uuid',
               '00000000-0000-4000-8000-0000000000d1', 'rlstesthead',
               '00000000-0000-4000-8000-0000000000a1')
      WHEN 'person_factor_trust' THEN
        format('factor_id = %L::uuid', '00000000-0000-4000-8000-0000000000c1')
      WHEN 'person_proof_uses' THEN
        format('proof_id = %L::uuid AND item = %L',
               '00000000-0000-4000-8000-0000000000a1', 'rls_test_item')
      WHEN 'person_proofs' THEN
        format('id = %L::uuid', '00000000-0000-4000-8000-0000000000a1')
      ELSE NULL
    END;
    IF pred IS NULL THEN
      RAISE EXCEPTION 'FAIL 3: no primary key filter for %', t;
    END IF;
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I WHERE %s', t, pred) INTO n;
    EXCEPTION WHEN insufficient_privilege THEN
      n := 0;
    END;
    IF n <> 1 THEN
      RAISE EXCEPTION 'FAIL 3: service_role sees % rows of the seeded key in %, expected 1', n, t;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS 3: service_role sees the seeded row in each table';
END
$check$;
RESET ROLE;

ROLLBACK;
