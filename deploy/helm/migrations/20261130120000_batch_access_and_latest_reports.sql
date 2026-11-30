-- 2026-11-30: two set-based reads for hot edge paths (DB-load pass, BL-2xx row in docs/BACKLOG.md).
--
-- 1. project_access_roles(user, projects[]): the worker heartbeat checked
--    access once per app per beat with project_access_role, ~7 calls a beat:
--    5,232 of the 6,168 project_access_role calls in 12 h (edge_logs joined
--    to function_edge_logs by request id, 2026-11-29 16:00Z to 11-30 04:00Z).
--    This answers every app in one call, row by row with the same function,
--    so the rule (owner > organization member > project member) has one
--    source. No caching: each call reads the live rows.
--
-- 2. project_latest_reports(projects[], seed_version): GET /v1/admin/projects
--    read the newest report and the newest SDK-stamped report with two
--    queries per app (sdk-observation.ts), ~28 report reads per list call.
--    One LATERAL ... LIMIT 1 per app on idx_reports_created
--    (project_id, created_at DESC), which already exists.
--
-- Additive and service-role only, like project_access_role. The edge code
-- falls back to the old per-app reads while these are missing (PGRST202 /
-- 42883), so an edge deploy may land before this migration.

set lock_timeout = '5s';

create or replace function public.project_access_roles(p_user_id uuid, p_project_ids uuid[])
returns table (project_id uuid, role text)
language sql
stable
set search_path = public
as $$
  select u.id, public.project_access_role(p_user_id, u.id)
  from unnest(p_project_ids) as u(id)
$$;

comment on function public.project_access_roles(uuid, uuid[]) is
  'The caller''s role on each project (project_access_role per id; null when none), in one call. api/shared.ts callerCanAccessProjects.';

revoke all on function public.project_access_roles(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.project_access_roles(uuid, uuid[]) to service_role;

create or replace function public.project_latest_reports(p_project_ids uuid[], p_seed_version text)
returns table (
  project_id uuid,
  last_report_at timestamptz,
  stamped_at timestamptz,
  sdk_package text,
  sdk_version text
)
language sql
stable
set search_path = public
as $$
  select
    u.id,
    latest.created_at,
    stamped.created_at,
    stamped.sdk_package,
    stamped.sdk_version
  from unnest(p_project_ids) as u(id)
  left join lateral (
    select r.created_at
    from public.reports r
    where r.project_id = u.id
    order by r.created_at desc
    limit 1
  ) latest on true
  left join lateral (
    select r.created_at, r.sdk_package, r.sdk_version
    from public.reports r
    where r.project_id = u.id
      and r.sdk_package is not null
      and r.sdk_version is not null
      and r.sdk_version <> p_seed_version
    order by r.created_at desc
    limit 1
  ) stamped on true
$$;

comment on function public.project_latest_reports(uuid[], text) is
  'Per project: the newest report''s created_at, and the newest report stamped with an SDK package and version (not the seed version). _shared/sdk-observation.ts fetchLatestReportsBatch.';

revoke all on function public.project_latest_reports(uuid[], text) from public, anon, authenticated;
grant execute on function public.project_latest_reports(uuid[], text) to service_role;
