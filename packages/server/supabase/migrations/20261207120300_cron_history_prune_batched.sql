-- ============================================================================
-- Job-log retention in bounded batches at a quiet hour (2026-12-05, owner: "housekeep old logs").
--
-- 20260924000900 pruned both job logs once a day in one unbounded DELETE each
-- (05:41 and 05:47 UTC, the middle of the Japanese working day). On the 2 GB
-- host a large backlog then means one large transaction at a busy hour.
-- This replaces both jobs with one function that deletes at most p_batch rows
-- per table per call, run four times a night (19:41-22:41 UTC, the quietest
-- hours in the 24 h load series of 2026-12-05). Daily inflow is about 11k
-- job_run_details rows and 3k cron_runs rows, so 4 x 5,000 keeps up with room.
--
-- Limits (owner, 2026-12-05: 30 days of cron_runs, 7 days of job details):
--   - cron.job_run_details: 7 days. A run that never recorded end_time (the
--     host restarted mid-run) is judged by start_time; the old rule kept those
--     forever.
--   - public.cron_runs: 30 days for every status (it was 90 days for failures;
--     admin_chart_events now marks cron failures of the last 30 days only), and
--     each job's newest row is never deleted, so a weekly or paused job never
--     reads as "never run" in cron_runs_latest.
-- One-time backlog on 2026-12-05 (owner-approved): 3,986 job_run_details and
-- 3,802 cron_runs rows (1,778 successes, then 2,024 older failures) deleted in
-- batches, then VACUUM (ANALYZE). Left older than 30 days: the 6 newest-per-job rows.
-- Rollback: unschedule 'mushi-cron-history-prune' and re-run 20260924000900.
-- ============================================================================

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

select cron.unschedule(jobid) from cron.job
where jobname in ('mushi-cron-history-retention', 'mushi-cron-runs-retention', 'mushi-cron-history-prune');

select cron.schedule(
  'mushi-cron-history-prune',
  '41 19-22 * * *',
  $job$select mushi.prune_cron_history(5000)$job$
);
