-- ============================================================================
-- One CI failure counts once (BL-430; owner, 2026-12-30).
--
-- Many repos end a run with a job that only sums up the others ("CI Gate", "required"). When a
-- test failed, that job failed too, and the CI page counted both: 127 of 518 code failures in the
-- week before 2026-12-30.
--
-- ci_repeated_failures names those rows: a failed job with one or two steps of its own and no
-- checkout, started after another job of the same run and attempt had failed. Same rule as
-- onlySumsUp in _shared/ci-jobs.ts; ci-repeated-failures.runtime.test.ts keeps them in step. The
-- heatmap (ci_jobs_hourly), the CI page's totals, All apps and the Slack answer all use it.
--
-- Called by the edge functions with the service role only, like ci_jobs_hourly.
-- ============================================================================

create or replace function public.ci_repeated_failures(p_project_ids uuid[], p_from timestamptz)
returns table (id uuid)
language sql
stable
set search_path = ''
as $$
  with failed as materialized (
    select j.id, j.project_id, j.run_id, j.run_attempt, j.job_id, j.gh_created_at, j.started_at, j.completed_at,
           case when jsonb_typeof(j.steps) = 'array' then j.steps else '[]'::jsonb end as steps
    from public.ci_jobs j
    where j.project_id = any (p_project_ids)
      -- A run can begin before the window that its last job falls into.
      and j.gh_created_at >= p_from - interval '1 day'
      and j.ci_kind = 'code_failure'
  )
  select s.id
  from failed s
  cross join lateral (
    select count(*) as own, count(*) filter (where st ->> 'name' ~* 'checkout') as checkouts
    from jsonb_array_elements(s.steps) st
    where st ->> 'conclusion' is distinct from 'skipped'
      and coalesce(st ->> 'name', '') !~* '^(set up|complete) job$'
  ) steps
  where s.gh_created_at >= p_from
    and steps.own between 1 and 2
    and steps.checkouts = 0
    and exists (
      select 1 from failed b
      where b.project_id = s.project_id
        and b.run_id = s.run_id
        and b.run_attempt = s.run_attempt
        and b.job_id <> s.job_id
        and b.completed_at <= s.started_at
    )
$$;

revoke all on function public.ci_repeated_failures(uuid[], timestamptz) from public, anon, authenticated;
grant execute on function public.ci_repeated_failures(uuid[], timestamptz) to service_role;

comment on function public.ci_repeated_failures(uuid[], timestamptz) is
  'CI jobs since p_from that failed only because another job of the same run failed (a "CI Gate" that sums up). Service role only.';

create or replace function public.ci_jobs_hourly(p_project_ids uuid[], p_from timestamptz)
returns table (
  hour timestamptz,
  jobs bigint,
  passed bigint,
  code_failures bigint,
  infra_failures bigint
)
language sql
stable
set search_path = ''
as $$
  select
    date_trunc('hour', j.gh_created_at, 'UTC') as hour,
    count(*) as jobs,
    count(*) filter (where j.ci_kind = 'passed') as passed,
    count(*) filter (where j.ci_kind = 'code_failure' and r.id is null) as code_failures,
    count(*) filter (where j.infra and j.status = 'completed') as infra_failures
  from public.ci_jobs j
  left join public.ci_repeated_failures(p_project_ids, p_from) r on r.id = j.id
  where j.project_id = any (p_project_ids)
    and j.gh_created_at >= p_from
  group by 1
  order by 1
$$;

comment on function public.ci_jobs_hourly(uuid[], timestamptz) is
  'Jobs, passes, code failures (each counted once, see ci_repeated_failures) and machine stops per UTC hour since p_from for the given projects (CI page week heatmap). Service role only.';
