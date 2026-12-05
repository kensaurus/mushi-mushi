-- =============================================================================
-- cron_runs_latest: the newest run of each job, read without scanning every run
--
-- The view was DISTINCT ON (job_name) over all of cron_runs (about 91k rows on 2026-12-05):
-- every read touched about 90k buffers (~700 MB, more than shared_buffers) and took 2.75 s,
-- and Health and the scheduled-jobs list read it on each page load. It flushed the cache of
-- a 2 GB database that was already out of memory.
--
-- The new definition walks the existing index idx_cron_runs_job_started (job_name,
-- started_at DESC): a recursive "next job name" step, then the newest row per name. Measured
-- live: about 575 buffers and 3 ms, the same 71 rows (EXCEPT both ways = 0).
--
-- Same columns, same order, same security_invoker; CREATE OR REPLACE keeps the grants. Two
-- runs of one job that started at the same instant now resolve to the higher id every time
-- (DISTINCT ON picked either). job_name is NOT NULL, so no null group is lost.
--
-- ROLLBACK:
--   create or replace view public.cron_runs_latest with (security_invoker = true) as
--   select distinct on (job_name) id, job_name, trigger, started_at, finished_at, duration_ms,
--          status, rows_affected, error_message, metadata, created_at
--     from public.cron_runs order by job_name, started_at desc;
-- Verify after apply:
--   explain (analyze, buffers) select * from public.cron_runs_latest;   -- hundreds of buffers, not ~90k
-- =============================================================================

create or replace view public.cron_runs_latest with (security_invoker = true) as
with recursive names as (
  (select c.job_name from public.cron_runs c order by c.job_name limit 1)
  union all
  select (select c.job_name from public.cron_runs c where c.job_name > n.job_name order by c.job_name limit 1)
    from names n
   where n.job_name is not null
)
select r.id, r.job_name, r.trigger, r.started_at, r.finished_at, r.duration_ms, r.status,
       r.rows_affected, r.error_message, r.metadata, r.created_at
  from names n
  cross join lateral (
    select c.*
      from public.cron_runs c
     where c.job_name = n.job_name
     order by c.started_at desc, c.id desc
     limit 1
  ) r
 where n.job_name is not null;
