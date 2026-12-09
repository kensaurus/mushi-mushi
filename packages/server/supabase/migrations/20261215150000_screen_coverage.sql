-- =============================================================================
-- Migration: 20261215150000_screen_coverage
-- Purpose:   ADR 0137 (Screens explores your app as a persona on your own
--            computer). One row per route of an explore run: where the route
--            came from (the code on the worker's clone, the sitemap, real
--            visitors, the explorer itself), how the run saw it (reached,
--            redirected, needs a sign-in, needs a role, needs an example
--            value, not found, error, orphan, not in code, not tried), and
--            the click paths that reached its states ("Settings › Billing tab
--            › Change plan dialog").
--
--            Written by the service role only, through
--            POST /v1/ux/captures/:runId/coverage (a worker key bound to the
--            run it claimed); read by project members, through the console's
--            GET /v1/admin/projects/:pid/ux-captures/coverage. ux_runs.
--            current_progress is capped at 16 KB, so the map cannot live there.
--
--            work_hosts.takes gains 'screens_explore': only a daemon that says
--            its mushi-ux explores is offered an explore run. A new take, never
--            a new meaning of 'screens_web' (an older daemon would take the
--            planned pages and say nothing).
--
-- Additive: one new table, its indexes and policies, and the takes CHECK only
-- widens. Nothing existing changes. The server stores a heartbeat without
-- 'screens_explore' while this is not applied (work-lanes.ts NEWER_TAKES), so
-- the order of apply and deploy does not stop any worker.
--
-- Verify:
--   select count(*) from public.screen_coverage;                    -- 0 right after apply
--   select policyname from pg_policies where tablename = 'screen_coverage';
--     -- screen_coverage_member_select, screen_coverage_service_write
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'work_hosts_takes_check'; -- has screens_explore
--
-- Rollback (drops only what this file made; nothing else reads it):
--   drop table if exists public.screen_coverage;
--   and the previous work_hosts_takes_check (20261212300400) once no host sends screens_explore.
-- =============================================================================

create table if not exists public.screen_coverage (
  id           uuid primary key default gen_random_uuid(),
  run_id       uuid not null references public.ux_runs(id) on delete cascade,
  project_id   uuid not null references public.projects(id) on delete cascade,
  -- The persona the run played; null = a plain visitor. A deleted persona keeps the rows.
  persona_id   uuid references public.project_personas(id) on delete set null,
  -- The route with ids collapsed and parameters as :name (/words/:id), without the app's base path.
  route_key    text not null check (char_length(route_key) between 1 and 300 and left(route_key, 1) = '/'),
  sources      text[] not null default '{}'::text[]
               check (sources <@ array['code', 'sitemap', 'visitor', 'explored']::text[]),
  status       text not null check (status in (
                 'reached', 'redirected', 'needs_sign_in', 'needs_role', 'needs_example',
                 'not_found', 'error', 'orphan', 'not_in_code', 'not_tried')),
  reason       text check (reason is null or char_length(reason) <= 300),
  final_path   text check (final_path is null or char_length(final_path) <= 300),
  -- At most 20 click paths: [{ label, kind, steps: [..], surfaceKey }].
  reached_via  jsonb not null default '[]'::jsonb check (jsonb_typeof(reached_via) = 'array'),
  -- The route's own picture in the run (ux_surfaces.surface_key's page key), when one was taken.
  surface_key  text check (surface_key is null or char_length(surface_key) <= 500),
  created_at   timestamptz not null default now(),
  -- One row per route, per persona, per run; a plain visitor (null persona) counts as one persona.
  constraint screen_coverage_once unique nulls not distinct (run_id, persona_id, route_key)
);

comment on table public.screen_coverage is
  'Screens coverage map (ADR 0137): one row per route of an explore run, reconciled against code routes, the sitemap and real visits. Written by the service role through the worker-bound coverage upload; read by project members.';

-- The console reads the newest run's map; a run's rows are replaced in one go.
create index if not exists idx_screen_coverage_project_created
  on public.screen_coverage (project_id, created_at desc);
create index if not exists idx_screen_coverage_run
  on public.screen_coverage (run_id);
create index if not exists idx_screen_coverage_persona
  on public.screen_coverage (persona_id)
  where persona_id is not null;

alter table public.screen_coverage enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'screen_coverage' and policyname = 'screen_coverage_member_select') then
    -- The bug_guards rule (20261210100000): project members read, through the org-aware helper.
    create policy screen_coverage_member_select on public.screen_coverage for select to authenticated
      using ((select private.is_project_member(project_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'screen_coverage' and policyname = 'screen_coverage_service_write') then
    create policy screen_coverage_service_write on public.screen_coverage for all to service_role using (true) with check (true);
  end if;
end $$;

revoke all on table public.screen_coverage from anon;
revoke insert, update, delete, truncate on table public.screen_coverage from authenticated;
grant select on table public.screen_coverage to authenticated;
grant all on table public.screen_coverage to service_role;

-- The daemon's closed list of takes (ADR 0137): + screens_explore.
set lock_timeout = '5s';
alter table public.work_hosts drop constraint if exists work_hosts_takes_check;
alter table public.work_hosts
  add constraint work_hosts_takes_check
    check (takes <@ array['fresh_eyes', 'fresh_eyes_persona', 'screens_capture', 'screens_web', 'fix_together', 'screens_branch', 'person_answer', 'local_infer', 'continue_pr', 'screens_explore']::text[]);
reset lock_timeout;
