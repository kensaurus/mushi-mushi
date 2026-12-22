-- ============================================================================
-- 20261222120000_recipe_collector_queue_catchup
--
-- Same queue as 20261217150100, dated after master's 20261219120000.
-- `supabase db push` can refuse the earlier file on a database whose last
-- applied migration is already later. This file creates the queue if that
-- happened, then rewires the crons. Fresh installs run both; the SQL is
-- idempotent.
--
-- Original queue notes:
-- 20261217150100_recipe_collector_queue
--
-- Report 186662b9-0612-452e-a30f-4d2dce7e256a: scheduled all-project recipe
-- collection exceeded the 60 s HTTP timeout and hit 546 WORKER_RESOURCE_LIMIT,
-- while the 03:40 watchdog retry started a second overlapping full run.
--
-- Fix:
--   1. Durable per-project queue (`public.recipe_collection_jobs`), service-role
--      only, one row per (run_date, project_id) plus one daily `finalize` row
--      (org portfolio rollups, retention prune, LLM cost reconciliation, failed
--      job and stale snapshot alerting).
--   2. `mushi-recipe-collector-daily` (03:35 UTC) enqueues all projects in SQL
--      (oldest connector/recipe snapshot first, no unused stagger).
--   3. `mushi-recipe-collector-tick` (* * * * *) posts to `recipe-collector`
--      with `{"trigger":"cron","mode":"tick"}` ONLY when
--      `mushi.recipe_collector_has_work()` is true: zero active leases (no
--      overlapping runs) and at least one due job or expired lease. Each tick
--      runs up to 3 projects sequentially inside a 45 s start budget (stopping
--      after 1 if a heavy project uses the budget), so ~90 projects finish in
--      the 30 min window before `radar-scan` at 04:05 UTC.
--   4. `public.claim_next_recipe_collection_job()` atomically reclaims expired
--      leases (retrying only the failed project up to max_attempts) and claims
--      at most one job at a time under an advisory transaction lock.
-- ============================================================================

create table if not exists public.recipe_collection_jobs (
  id uuid primary key default gen_random_uuid(),
  run_date date not null,
  kind text not null check (kind in ('project', 'finalize')),
  project_id uuid references public.projects(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts smallint not null default 0,
  max_attempts smallint not null default 2,
  run_after timestamptz not null default now(),
  claimed_at timestamptz,
  lease_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  last_error text,
  result jsonb,
  created_at timestamptz not null default now(),
  constraint recipe_collection_jobs_kind_project check (
    (kind = 'project' and project_id is not null)
    or (kind = 'finalize' and project_id is null)
  )
);

create unique index if not exists recipe_collection_jobs_daily_unique
  on public.recipe_collection_jobs (
    run_date,
    kind,
    coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

create index if not exists recipe_collection_jobs_active_due
  on public.recipe_collection_jobs (status, run_after)
  where status in ('queued', 'running');

create index if not exists recipe_collection_jobs_project_id
  on public.recipe_collection_jobs (project_id)
  where project_id is not null;

alter table public.recipe_collection_jobs enable row level security;

-- Dated before 20261218350000, so a fresh install runs this before
-- require_second_step exists. The later policy migrations cover that install.
do $$
begin
  if to_regprocedure('public.require_second_step(regclass)') is not null then
    perform public.require_second_step('public.recipe_collection_jobs');
  end if;
end
$$;

drop policy if exists recipe_collection_jobs_service_all on public.recipe_collection_jobs;
create policy recipe_collection_jobs_service_all on public.recipe_collection_jobs
  for all to service_role using (true) with check (true);

revoke all on table public.recipe_collection_jobs from public, anon, authenticated;
grant all on table public.recipe_collection_jobs to service_role;

comment on table public.recipe_collection_jobs is
  'Durable per-project daily queue for recipe-collector so each edge invocation collects bounded chunks without overlapping retries.';

-- Enqueue per-project collection jobs (oldest snapshot first) plus one finalize job for a UTC day.
create or replace function mushi.enqueue_daily_recipe_collection(
  p_run_date date default (now() at time zone 'utc')::date
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_inserted integer := 0;
begin
  with candidates as (
    select project_id from public.project_repos where is_primary = true
    union
    select project_id from public.connector_bindings
    union
    select project_id from public.connector_instances where project_id is not null
  ),
  ranked as (
    select
      c.project_id,
      row_number() over (
        order by
          least(
            coalesce((
              select min(cs.observed_at)
              from public.connector_snapshots cs
              where cs.project_id = c.project_id
                and cs.is_current = true
            ), '-infinity'::timestamptz),
            coalesce((
              select rs.captured_at
              from public.app_recipe_snapshots rs
              where rs.project_id = c.project_id
                and rs.is_current = true
              limit 1
            ), '-infinity'::timestamptz)
          ) asc,
          c.project_id asc
      ) as ord
    from candidates c
    join public.projects p on p.id = c.project_id
  ),
  ins as (
    insert into public.recipe_collection_jobs (run_date, kind, project_id, run_after, created_at)
    select
      p_run_date,
      'project',
      r.project_id,
      now(),
      now() + ((r.ord - 1) * interval '1 millisecond')
    from ranked r
    on conflict (run_date, kind, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid))
      do nothing
    returning 1
  )
  select count(*) into v_inserted from ins;

  insert into public.recipe_collection_jobs (run_date, kind, project_id, run_after)
  values (p_run_date, 'finalize', null, now())
  on conflict (run_date, kind, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid))
    do nothing;

  delete from public.recipe_collection_jobs
   where status in ('done', 'failed')
     and created_at < now() - interval '14 days';

  return v_inserted;
end;
$function$;

revoke all on function mushi.enqueue_daily_recipe_collection(date) from public, anon, authenticated;
grant execute on function mushi.enqueue_daily_recipe_collection(date) to service_role;

-- True only when no worker holds an active lease AND at least one job is due or expired.
create or replace function mushi.recipe_collector_has_work()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    not exists (
      select 1
      from public.recipe_collection_jobs j
      where j.status = 'running'
        and j.lease_until > now()
    )
    and (
      exists (
        select 1
        from public.recipe_collection_jobs j
        where j.status = 'running'
          and j.lease_until <= now()
      )
      or exists (
        select 1
        from public.recipe_collection_jobs j
        where j.status = 'queued'
          and j.kind = 'project'
          and j.run_after <= now()
      )
      or exists (
        select 1
        from public.recipe_collection_jobs f
        where f.status = 'queued'
          and f.kind = 'finalize'
          and f.run_after <= now()
          and not exists (
            select 1
            from public.recipe_collection_jobs p
            where p.run_date = f.run_date
              and p.kind = 'project'
              and p.status in ('queued', 'running')
          )
      )
    )
$$;

revoke all on function mushi.recipe_collector_has_work() from public, anon, authenticated;

-- Atomically reclaim expired leases and claim at most one due job.
create or replace function public.claim_next_recipe_collection_job(p_lease_seconds integer default 300)
returns setof public.recipe_collection_jobs
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_lease integer := greatest(30, coalesce(p_lease_seconds, 300));
  v_job public.recipe_collection_jobs;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('recipe_collection_jobs_claim'));

  -- Reclaim expired leases: retry only that job if attempts remain, else mark failed.
  update public.recipe_collection_jobs
     set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
         run_after = case when attempts >= max_attempts then run_after else now() + interval '5 minutes' end,
         finished_at = case when attempts >= max_attempts then now() else finished_at end,
         lease_until = null,
         last_error = coalesce(last_error, 'Worker timed out or hit resource limit before finishing')
   where status = 'running'
     and lease_until <= now();

  -- Never overlap an in-flight collection run.
  if exists (
    select 1
    from public.recipe_collection_jobs
    where status = 'running'
      and lease_until > now()
  ) then
    return;
  end if;

  -- Claim the oldest due project job first.
  select *
    into v_job
    from public.recipe_collection_jobs
   where status = 'queued'
     and kind = 'project'
     and run_after <= now()
   order by run_date asc, run_after asc, created_at asc
   limit 1
     for update skip locked;

  -- Otherwise claim a due finalize job whose projects for that day have all settled.
  if v_job.id is null then
    select f.*
      into v_job
      from public.recipe_collection_jobs f
     where f.status = 'queued'
       and f.kind = 'finalize'
       and f.run_after <= now()
       and not exists (
         select 1
         from public.recipe_collection_jobs p
         where p.run_date = f.run_date
           and p.kind = 'project'
           and p.status in ('queued', 'running')
       )
     order by f.run_date asc, f.run_after asc, f.created_at asc
     limit 1
       for update of f skip locked;
  end if;

  if v_job.id is null then
    return;
  end if;

  update public.recipe_collection_jobs
     set status = 'running',
         attempts = attempts + 1,
         claimed_at = now(),
         started_at = coalesce(started_at, now()),
         lease_until = now() + make_interval(secs => v_lease)
   where id = v_job.id
   returning * into v_job;

  return next v_job;
end;
$function$;

revoke all on function public.claim_next_recipe_collection_job(integer) from public, anon, authenticated;
grant execute on function public.claim_next_recipe_collection_job(integer) to service_role;

-- Rewire pg_cron: daily SQL enqueue at 03:35 UTC + gated 1-minute tick.
do $$
begin
  if to_regclass('cron.job') is null then
    return;
  end if;

  if exists (select 1 from cron.job where jobname = 'mushi-recipe-collector-daily') then
    perform cron.alter_job(
      (select jobid from cron.job where jobname = 'mushi-recipe-collector-daily'),
      schedule := '35 3 * * *',
      command := $cmd$select mushi.enqueue_daily_recipe_collection();$cmd$
    );
  else
    perform cron.schedule(
      'mushi-recipe-collector-daily',
      '35 3 * * *',
      $cmd$select mushi.enqueue_daily_recipe_collection();$cmd$
    );
  end if;

  if exists (select 1 from cron.job where jobname = 'mushi-recipe-collector-tick') then
    perform cron.alter_job(
      (select jobid from cron.job where jobname = 'mushi-recipe-collector-tick'),
      schedule := '* * * * *',
      command := $cmd$select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron', 'mode', 'tick'), 150000) where mushi.recipe_collector_has_work();$cmd$
    );
  else
    perform cron.schedule(
      'mushi-recipe-collector-tick',
      '* * * * *',
      $cmd$select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron', 'mode', 'tick'), 150000) where mushi.recipe_collector_has_work();$cmd$
    );
  end if;
end
$$;

notify pgrst, 'reload schema';
