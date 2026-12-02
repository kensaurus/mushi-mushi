-- Control evidence history (migration 20261202220100, ADR 0090 follow-up).
-- Run after migrations, as a superuser:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/control_evidence_history.test.sql
--
-- 1. mushi-cron-history-retention keeps a control job's run history for 400
--    days and every other job's for 7 days (it runs the scheduled command).
-- 2. mushi_rls_policy_coverage_snapshot() counts policies and client (anon/authenticated)
--    privileges per table, and only service_role may call it.

BEGIN;

-- ─── 1. Cron history ────────────────────────────────────────────────────────
SELECT cron.schedule('mushi-soc2-evidence', '30 4 * * *', 'select 1');
SELECT cron.schedule('cevh-test-noisy-job', '* * * * *', 'select 1');

INSERT INTO cron.job_run_details (jobid, status, start_time, end_time)
SELECT j.jobid, 'succeeded', now() - v.age, now() - v.age
  FROM cron.job j
  JOIN (VALUES ('mushi-soc2-evidence', interval '30 days'),
               ('mushi-soc2-evidence', interval '401 days'),
               ('cevh-test-noisy-job', interval '30 days'),
               ('cevh-test-noisy-job', interval '3 days')) AS v(name, age)
    ON v.name = j.jobname;

DO $run$
DECLARE
  v_cmd text;
BEGIN
  SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'mushi-cron-history-retention';
  IF v_cmd IS NULL THEN RAISE EXCEPTION 'mushi-cron-history-retention is not scheduled'; END IF;
  EXECUTE v_cmd;
END
$run$;

DO $check$
DECLARE
  v_control_30 int;
  v_control_401 int;
  v_noisy_30 int;
  v_noisy_3 int;
BEGIN
  SELECT count(*) FILTER (WHERE d.end_time < now() - interval '29 days' AND d.end_time > now() - interval '31 days'),
         count(*) FILTER (WHERE d.end_time < now() - interval '400 days')
    INTO v_control_30, v_control_401
    FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
   WHERE j.jobname = 'mushi-soc2-evidence';
  SELECT count(*) FILTER (WHERE d.end_time < now() - interval '29 days'),
         count(*) FILTER (WHERE d.end_time > now() - interval '4 days')
    INTO v_noisy_30, v_noisy_3
    FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
   WHERE j.jobname = 'cevh-test-noisy-job';
  IF v_control_30 <> 1 THEN RAISE EXCEPTION 'FAIL 1a: a control job''s 30-day-old run was deleted (left %)', v_control_30; END IF;
  IF v_control_401 <> 0 THEN RAISE EXCEPTION 'FAIL 1b: a control job''s 401-day-old run was kept'; END IF;
  IF v_noisy_30 <> 0 THEN RAISE EXCEPTION 'FAIL 1c: a noisy job''s 30-day-old run was kept'; END IF;
  IF v_noisy_3 <> 1 THEN RAISE EXCEPTION 'FAIL 1d: a noisy job''s 3-day-old run was deleted'; END IF;
  RAISE NOTICE 'PASS 1: control history 400 days, other jobs 7 days';
END
$check$;

-- ─── 2. RLS coverage with policy counts ─────────────────────────────────────
CREATE TABLE public.cevh_no_rls (id int);
CREATE TABLE public.cevh_rls_no_policy (id int);
ALTER TABLE public.cevh_rls_no_policy ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.cevh_rls_policy (id int);
ALTER TABLE public.cevh_rls_policy ENABLE ROW LEVEL SECURITY;
CREATE POLICY cevh_read ON public.cevh_rls_policy FOR SELECT USING (true);
CREATE TABLE public.cevh_rls_client_grant (id int);
ALTER TABLE public.cevh_rls_client_grant ENABLE ROW LEVEL SECURITY;
-- TRUNCATE ignores RLS, so a client TRUNCATE alone is a client privilege.
CREATE TABLE public.cevh_rls_truncate (id int);
ALTER TABLE public.cevh_rls_truncate ENABLE ROW LEVEL SECURITY;
-- Default ACLs may grant client roles on new tables; set each case explicitly.
REVOKE ALL ON public.cevh_no_rls, public.cevh_rls_no_policy, public.cevh_rls_policy, public.cevh_rls_client_grant,
  public.cevh_rls_truncate FROM PUBLIC, anon, authenticated;
GRANT TRUNCATE ON public.cevh_rls_truncate TO anon;
-- MAINTAIN (Postgres 17+) allows LOCK TABLE in any mode: a client privilege too.
CREATE TABLE public.cevh_rls_maintain (id int);
ALTER TABLE public.cevh_rls_maintain ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cevh_rls_maintain FROM PUBLIC, anon, authenticated;
DO $g$ BEGIN
  IF current_setting('server_version_num')::int >= 170000 THEN
    EXECUTE 'GRANT MAINTAIN ON public.cevh_rls_maintain TO authenticated';
  END IF;
END $g$;
GRANT SELECT ON public.cevh_rls_policy TO authenticated;
GRANT SELECT, DELETE ON public.cevh_rls_client_grant TO authenticated;

DO $check$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM public.mushi_rls_policy_coverage_snapshot() WHERE table_name LIKE 'cevh\_%' ORDER BY table_name LOOP
    IF (r.table_name = 'cevh_no_rls' AND (r.rls_enabled OR r.policy_count <> 0))
       OR (r.table_name = 'cevh_rls_no_policy' AND (NOT r.rls_enabled OR r.policy_count <> 0 OR r.client_privileges <> '{}'::text[]))
       OR (r.table_name = 'cevh_rls_policy' AND (NOT r.rls_enabled OR r.policy_count <> 1
                                                 OR r.client_privileges <> '{authenticated:SELECT}'::text[]))
       OR (r.table_name = 'cevh_rls_client_grant' AND (NOT r.rls_enabled OR r.policy_count <> 0
                                                       OR r.client_privileges <> '{authenticated:DELETE,authenticated:SELECT}'::text[]))
       OR (r.table_name = 'cevh_rls_truncate' AND (NOT r.rls_enabled OR r.policy_count <> 0
                                                   OR r.client_privileges <> '{anon:TRUNCATE}'::text[]))
       OR (r.table_name = 'cevh_rls_maintain' AND (NOT r.rls_enabled OR r.policy_count <> 0
                                                   OR r.client_privileges <> CASE WHEN current_setting('server_version_num')::int >= 170000
                                                                                  THEN '{authenticated:MAINTAIN}'::text[] ELSE '{}'::text[] END)) THEN
      RAISE EXCEPTION 'FAIL 2a: wrong coverage row %', row_to_json(r);
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.mushi_rls_policy_coverage_snapshot() WHERE table_name LIKE 'cevh\_%') <> 6 THEN
    RAISE EXCEPTION 'FAIL 2b: test tables missing from the snapshot';
  END IF;
  IF has_function_privilege('anon', 'public.mushi_rls_policy_coverage_snapshot()', 'execute')
     OR has_function_privilege('authenticated', 'public.mushi_rls_policy_coverage_snapshot()', 'execute') THEN
    RAISE EXCEPTION 'FAIL 2c: a client role can call the coverage snapshot';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.mushi_rls_policy_coverage_snapshot()', 'execute') THEN
    RAISE EXCEPTION 'FAIL 2d: service_role cannot call the coverage snapshot';
  END IF;
  RAISE NOTICE 'PASS 2: policy counts and client privileges per table, service_role only';
END
$check$;

ROLLBACK;
