-- Person-proof tables: RLS on, one service_role policy, no client access
-- (migration 20261217150000, Supabase advisor rls_enabled_no_policy).
-- Run after migrations, as a superuser:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/person_proof_tables_rls.test.sql
--
-- 1. Each of the five tables has RLS enabled and exactly one policy, for service_role only.
-- 2. With one row per table seeded as the owner role, anon and authenticated see 0 rows
--    in each table (a permission error counts as seeing none: the tables also have their
--    client grants revoked).
-- 3. service_role sees the seeded row in each table.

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

SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000000b1","role":"authenticated"}', true);

SET LOCAL ROLE anon;
DO $check$
DECLARE
  t text;
  n integer;
BEGIN
  FOREACH t IN ARRAY ARRAY['fix_hold_decisions', 'fix_verified_reads', 'person_factor_trust',
                           'person_proof_uses', 'person_proofs'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    EXCEPTION WHEN insufficient_privilege THEN
      n := 0;
    END;
    IF n <> 0 THEN
      RAISE EXCEPTION 'FAIL 2a: anon sees % rows in %', n, t;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS 2a: anon sees 0 rows in each table';
END
$check$;
RESET ROLE;

SET LOCAL ROLE authenticated;
DO $check$
DECLARE
  t text;
  n integer;
BEGIN
  FOREACH t IN ARRAY ARRAY['fix_hold_decisions', 'fix_verified_reads', 'person_factor_trust',
                           'person_proof_uses', 'person_proofs'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    EXCEPTION WHEN insufficient_privilege THEN
      n := 0;
    END;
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
BEGIN
  FOREACH t IN ARRAY ARRAY['fix_hold_decisions', 'fix_verified_reads', 'person_factor_trust',
                           'person_proof_uses', 'person_proofs'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    EXCEPTION WHEN insufficient_privilege THEN
      n := 0;
    END;
    IF n <> 1 THEN
      RAISE EXCEPTION 'FAIL 3: service_role sees % rows in %, expected 1', n, t;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS 3: service_role sees the seeded row in each table';
END
$check$;
RESET ROLE;

ROLLBACK;
