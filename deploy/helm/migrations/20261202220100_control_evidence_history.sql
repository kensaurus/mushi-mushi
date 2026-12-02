-- ============================================================================
-- 20261202220100_control_evidence_history
--
-- Two evidence fixes from the SOC 2 readiness review (ADR 0090 follow-up).
--
-- 1. RLS coverage with policy counts and client privileges.
--    mushi_rls_coverage_snapshot() reports only the RLS flag. The
--    soc2-evidence collector now reads this function: a table with RLS on,
--    no policy and no anon/authenticated table privilege (SELECT, INSERT,
--    UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER or MAINTAIN) is server-only by design
--    (pass); one where a client role still holds a privilege is reported
--    (warn), since that grant was meant to be opened by a policy or revoked.
--    The old function stays: the collector falls back to it until this
--    migration is applied.
--
-- 2. pg_cron run history for control jobs. 20260924000900 prunes
--    cron.job_run_details after 7 days for every job, which also deletes the
--    record that the scheduled controls ran. Control jobs (retention and
--    deletion, evidence, alerting, safety stops) now keep 400 days; every
--    other job keeps 7 days. Measured 2026-12-02 (read-only): 28 MB for
--    76,131 rows over 7 days, almost all from minute-level jobs; the control
--    list below adds about 25,000 rows (~9 MB) at 400 days.
--
--    The list is a function so a new control job is one reviewed line. A job
--    that is renamed or dropped falls back to 7 days.
-- ============================================================================

-- 1. RLS coverage with policy counts ------------------------------------------

-- client_privileges: the table privileges anon or authenticated hold, as
-- 'role:PRIVILEGE'. TRUNCATE, REFERENCES, TRIGGER and (Postgres 17+)
-- MAINTAIN count too: TRUNCATE ignores RLS, MAINTAIN allows LOCK TABLE in any
-- mode. RLS on, no policy and no client privilege is server-only
-- by design; RLS on, no policy and a client privilege is a grant someone
-- meant to open or forgot to revoke, which the collector reports.
drop function if exists public.mushi_rls_policy_coverage_snapshot();
create function public.mushi_rls_policy_coverage_snapshot()
returns table(table_name text, rls_enabled boolean, policy_count integer, client_privileges text[])
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select c.relname::text,
         c.relrowsecurity,
         (select count(*)::integer from pg_catalog.pg_policy p where p.polrelid = c.oid),
         coalesce((select array_agg(r.rolname || ':' || v.priv order by r.rolname, v.priv)
                     from (values ('anon'), ('authenticated')) as r(rolname)
                    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                                      ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) as v(priv)
                    where exists (select 1 from pg_catalog.pg_roles x where x.rolname = r.rolname)
                      -- MAINTAIN exists from Postgres 17; asking an older server errors.
                      and case when v.priv = 'MAINTAIN' and current_setting('server_version_num')::int < 170000 then false
                               else pg_catalog.has_table_privilege(r.rolname, c.oid, v.priv) end), '{}'::text[])
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where c.relkind = 'r'
     and n.nspname = 'public'
     and c.relname not like 'pg\_%'
     and c.relname not like '\_%'
   order by c.relname;
$$;

revoke all on function public.mushi_rls_policy_coverage_snapshot() from public;
revoke all on function public.mushi_rls_policy_coverage_snapshot() from anon, authenticated;
grant execute on function public.mushi_rls_policy_coverage_snapshot() to service_role;

comment on function public.mushi_rls_policy_coverage_snapshot() is
  'SOC 2 CC6.1 evidence: each public table, whether RLS is on, its policy count, and the privileges anon/authenticated hold. service_role only.';

-- 2. Control-job run history: 400 days ----------------------------------------

create or replace function public.cron_history_control_jobs()
returns text[]
language sql
immutable
set search_path = pg_catalog
as $$
  select array[
    -- Retention and deletion
    'mushi-retention-sweep-daily',
    'mushi-data-retention-daily',
    'mushi-soc2-retention-sweep',
    'mushi-telemetry-retention',
    'mushi-cron-history-retention',
    'mushi-cron-runs-retention',
    'mushi-backend-spans-ttl-sweep',
    'product-events-retention',
    'prune_sandbox_events_per_project',
    -- Evidence
    'mushi-soc2-evidence',
    -- Monitoring and alerting
    'mushi-vuln-watch',
    'mushi-anomaly-detector',
    'detect-reward-anomalies',
    'usage-alerts-hourly',
    'mushi-judge-batch-nightly',
    -- Safety stops (ADR 0092)
    'mushi-agent-behaviour-daily'
  ]::text[];
$$;

revoke all on function public.cron_history_control_jobs() from public;
revoke all on function public.cron_history_control_jobs() from anon, authenticated;
grant execute on function public.cron_history_control_jobs() to service_role;

comment on function public.cron_history_control_jobs() is
  'pg_cron jobs whose run history is control evidence: kept 400 days by mushi-cron-history-retention (others 7 days).';

do $cron$
begin
  if to_regclass('cron.job') is null or to_regclass('cron.job_run_details') is null then
    raise notice 'pg_cron not installed; skipping mushi-cron-history-retention';
    return;
  end if;

  perform cron.unschedule(jobid) from cron.job where jobname = 'mushi-cron-history-retention';

  perform cron.schedule(
    'mushi-cron-history-retention',
    '41 5 * * *',
    $job$delete from cron.job_run_details d
          where d.end_time < now() - interval '400 days'
             or (d.end_time < now() - interval '7 days'
                 and not exists (select 1
                                   from cron.job j
                                  where j.jobid = d.jobid
                                    and j.jobname = any (public.cron_history_control_jobs())))$job$
  );

  if not exists (
    select 1 from cron.job
     where active and jobname = 'mushi-cron-history-retention' and schedule = '41 5 * * *'
       and command like '%cron_history_control_jobs%'
  ) then
    raise exception 'mushi-cron-history-retention was not rescheduled with the control-job filter';
  end if;
end
$cron$;
