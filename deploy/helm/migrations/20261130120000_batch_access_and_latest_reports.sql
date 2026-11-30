-- 2026-11-30: three set-based reads for hot edge paths (DB-load pass; BL-258, BL-260 in docs/BACKLOG.md).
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
-- 3. local_followup_inputs: see its own comment block below.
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

-- 3. local_followup_inputs(project, agents[], since, limit): GET
--    /v1/admin/projects/:id/local-followups, which every `mushi work --daemon`
--    lane polls each 15 min (~1.1k lists a day), read fix_attempts, then
--    fix_reviews, fix_review_followups and fix_events three times: ~6
--    PostgREST calls a list (3,408 for 561 lists in 12 h). This returns the
--    same rows in one call; every rule stays in TypeScript. `live` mirrors the
--    route's own filter (not merged, not closed), a superset of the attempts
--    it offers; rows for the others are ignored there.

create or replace function public.local_followup_inputs(
  p_project_id uuid,
  p_agents text[],
  p_since timestamptz,
  p_limit integer
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with a as (
    select fa.id, fa.project_id, fa.report_id, fa.agent, fa.pr_url, fa.pr_number, fa.pr_state,
           fa.merged_at, fa.repo_id, fa.commit_sha, fa.ci_infra, fa.created_at
    from public.fix_attempts fa
    where fa.project_id = p_project_id
      and fa.agent = any(p_agents)
      and fa.pr_url is not null
      and fa.merged_at is null
      and fa.created_at >= p_since
    order by fa.created_at desc
    limit p_limit
  ),
  live as (
    select a.id from a
    where a.pr_state is distinct from 'merged' and a.pr_state is distinct from 'closed'
  )
  select jsonb_build_object(
    'attempts', coalesce((select jsonb_agg(to_jsonb(a) - 'created_at' order by a.created_at desc) from a), '[]'::jsonb),
    'reviews', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', r.fix_attempt_id, 'status', r.status, 'verdict', r.verdict, 'head_sha', r.head_sha, 'findings', r.findings))
      from public.fix_reviews r
      where r.fix_attempt_id in (select id from live)
    ), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', e.fix_attempt_id, 'kind', e.kind, 'dedupe_key', e.dedupe_key))
      from public.fix_events e
      where e.fix_attempt_id in (select id from live)
        and (e.dedupe_key like 'local-followup:%' or e.dedupe_key like 'local-followup-skip:%' or e.dedupe_key like 'local-ci-repair-request:%')
    ), '[]'::jsonb),
    'cloud_rounds', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', f.fix_attempt_id, 'head_sha_before', f.head_sha_before))
      from public.fix_review_followups f
      where f.fix_attempt_id in (select id from live) and f.cursor_agent_id is not null
    ), '[]'::jsonb)
  )
$$;

comment on function public.local_followup_inputs(uuid, text[], timestamptz, integer) is
  'The rows GET /v1/admin/projects/:id/local-followups reads (attempts, their reviews, local round / skip / CI-repair-request events, cloud rounds) in one call. api/routes/local-followups.ts listInputs.';

revoke all on function public.local_followup_inputs(uuid, text[], timestamptz, integer) from public, anon, authenticated;
grant execute on function public.local_followup_inputs(uuid, text[], timestamptz, integer) to service_role;
