-- The scheduled-job catalog for the Health page (Scheduled jobs tab, its overview
-- count and the server doctor): every active pg_cron job, the edge function it
-- calls, and pg_cron's own last run. PostgREST cannot read the cron schema, so this
-- is a SECURITY DEFINER read for the service role only.
--
-- Before this, Health listed three hand-picked jobs and said "Jobs OK 3/3" while
-- the catalog held 79. _shared/scheduled-jobs.ts turns these rows plus
-- cron_runs_latest into one status per job.
--
-- Cost: max(runid) per job is one pass over cron.job_run_details (about 36 ms at
-- 80k rows) plus one primary-key lookup per job; a sort per job was 276 ms.

create or replace function public.mushi_scheduled_jobs()
returns table (
  jobname text,
  schedule text,
  target text,
  last_cron_at timestamptz,
  last_cron_status text,
  last_cron_message text
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with last as (
    select d.jobid, max(d.runid) as runid
      from cron.job_run_details d
     group by d.jobid
  )
  select j.jobname::text,
         j.schedule::text,
         substring(j.command from '(?:cron_http_post|edge_function_post)\(\s*''([^'']+)''')::text,
         d.start_time,
         d.status::text,
         left(split_part(coalesce(d.return_message, ''), E'\n', 1), 300)
    from cron.job j
    left join last l on l.jobid = j.jobid
    left join cron.job_run_details d on d.runid = l.runid
   where j.active
   order by j.jobname;
$function$;

revoke all on function public.mushi_scheduled_jobs() from public, anon, authenticated;
grant execute on function public.mushi_scheduled_jobs() to service_role;
