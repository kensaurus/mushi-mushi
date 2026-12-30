-- ============================================================================
-- Control jobs keep their run history for 400 days again (ADR 0090; owner, 2026-12-30).
--
-- 20261207120300 replaced both prune jobs with mushi.prune_cron_history and lost the rule of
-- 20261202220100: it deleted every cron.job_run_details row after 7 days, control jobs included.
-- This replaces the function only. The job 'mushi-cron-history-prune' keeps its id, so its own
-- history stays attached to it. History that is already gone does not come back.
--
-- The list of control jobs drops the two prune jobs that no longer exist and gains the one that
-- replaced them, plus two daily controls added since: the sign-in clean-up and the security check.
-- Rollback: re-run the function bodies of 20261207120300 and 20261202220100.
-- ============================================================================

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
    'mushi-cron-history-prune',
    'mushi-backend-spans-ttl-sweep',
    'mushi-sign-in-leftovers-prune',
    'product-events-retention',
    'prune_sandbox_events_per_project',
    -- Evidence
    'mushi-soc2-evidence',
    -- Monitoring and alerting
    'mushi-vuln-watch',
    'mushi-security-check',
    'mushi-anomaly-detector',
    'detect-reward-anomalies',
    'usage-alerts-hourly',
    'mushi-judge-batch-nightly',
    -- Safety stops (ADR 0092)
    'mushi-agent-behaviour-daily'
  ]::text[];
$$;

comment on function public.cron_history_control_jobs() is
  'pg_cron jobs whose run history is control evidence: kept 400 days by mushi.prune_cron_history (others 7 days).';

create or replace function mushi.prune_cron_history(p_batch integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  n_details integer;
  n_runs integer;
  lim integer := greatest(1, least(coalesce(p_batch, 5000), 20000));
begin
  delete from cron.job_run_details d
  where d.ctid in (
    select x.ctid from cron.job_run_details x
    where coalesce(x.end_time, x.start_time) < now() - interval '7 days'
      and (
        coalesce(x.end_time, x.start_time) < now() - interval '400 days'
        or not exists (
          select 1 from cron.job j
          where j.jobid = x.jobid
            and j.jobname = any (public.cron_history_control_jobs())
        )
      )
    limit lim
  );
  get diagnostics n_details = row_count;

  delete from public.cron_runs r
  where r.ctid in (
    select c.ctid from public.cron_runs c
    where c.started_at < now() - interval '30 days'
      and exists (
        select 1 from public.cron_runs newer
        where newer.job_name = c.job_name and newer.started_at > c.started_at
      )
    limit lim
  );
  get diagnostics n_runs = row_count;

  return jsonb_build_object('job_run_details', n_details, 'cron_runs', n_runs);
end
$$;

revoke all on function mushi.prune_cron_history(integer) from public, anon, authenticated;
