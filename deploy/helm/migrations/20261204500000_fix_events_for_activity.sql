-- GET /v1/admin/repo/activity was cancelled with SQLSTATE 57014.
--
-- The route loaded the stored events of the attempts it already listed:
--   project_id = $p and fix_attempt_id = any($ids) order by at desc limit 2000
-- The planner walks idx_fix_events_project_id (or the project created_at
-- index) and filters. The read grows with the project's history. On
-- 2026-10-29 the 8s statement_timeout cancelled it (Sentry 7809785022) and
-- the route answered 500.
--
-- Ordering the same filter by created_at can stop early on
-- (project_id, created_at) only while matches are dense. Fewer than 2000
-- matching rows makes it read the whole project. It also keeps a different
-- 2000 rows whenever at and created_at differ.
--
-- The per-attempt range uses the index on (fix_attempt_id, at) from
-- 20260422060000, scanned backward, or (fix_attempt_id, at desc) from
-- 20261111090100 when that build is present. Either one stops at the limit.
--
-- fix_events_for_activity keeps the newest p_limit rows by at. Each attempt
-- contributes its own newest p_limit rows through (fix_attempt_id, at desc),
-- which stops at the limit, and the outer limit keeps the newest p_limit of
-- those. An event in the global newest K is among its attempt's newest K, so
-- this is the same set as one sort of every matching row. The route already
-- checked the caller and passes attempt ids from that project.

set lock_timeout = '5s';

create or replace function public.fix_events_for_activity(
  p_project_id uuid,
  p_attempt_ids uuid[],
  p_limit integer
)
returns table (
  fix_attempt_id uuid,
  kind text,
  status text,
  label text,
  detail text,
  at timestamptz
)
language sql
stable
security invoker
set search_path to 'pg_catalog', 'public'
as $fn$
  select e.fix_attempt_id, e.kind, e.status, e.label, e.detail, e.at
  from (
    select distinct u.id
    from unnest(coalesce(p_attempt_ids, array[]::uuid[])) as u(id)
    where u.id is not null
  ) attempts
  cross join lateral (
    select fe.fix_attempt_id, fe.kind, fe.status, fe.label, fe.detail, fe.at
    from public.fix_events fe
    where fe.fix_attempt_id = attempts.id
      and fe.project_id = p_project_id
    order by fe.at desc
    limit least(greatest(coalesce(p_limit, 2000), 1), 2000)
  ) e
  order by e.at desc
  limit least(greatest(coalesce(p_limit, 2000), 1), 2000);
$fn$;

comment on function public.fix_events_for_activity(uuid, uuid[], integer) is
  'Newest fix_events by at for GET /v1/admin/repo/activity. One index range per attempt, then the same cap again. Service role only.';

revoke all on function public.fix_events_for_activity(uuid, uuid[], integer) from public, anon, authenticated;
grant execute on function public.fix_events_for_activity(uuid, uuid[], integer) to service_role;
