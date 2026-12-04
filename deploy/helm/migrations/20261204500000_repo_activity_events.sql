-- GET /v1/admin/repo/activity reads the stored events of the project's
-- newest fix attempts. The PostgREST shape
--   project_id = $p and fix_attempt_id = any($ids) order by at desc limit 2000
-- is planned from idx_fix_events_project_id: it reads the project's history
-- and then filters. That statement was cancelled (57014) under the 8s
-- statement timeout, and the route returned HTTP 500.
--
-- This function starts from the attempt ids. Each id is an index lookup on
-- (fix_attempt_id, at), already ordered by event time, and the project
-- filter stays in the lookup so a row for another project is not returned.
-- The cap is applied per attempt and again on the merged rows, both by `at`,
-- so a later `created_at` cannot displace a newer event. At most 200 attempt
-- ids are read, the same cap as the route.

set lock_timeout = '5s';

-- The attempt index is what the lookup below uses. 20261111090100 creates it
-- concurrently, which a transactional runner skips. Build it here when it
-- is missing so the function does not fall back to a scan of the table.
create index if not exists idx_fix_events_attempt_at
  on public.fix_events (fix_attempt_id, at desc);

create or replace function public.repo_activity_events(
  p_project_id uuid,
  p_attempt_ids uuid[],
  p_limit integer default 2000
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
set search_path = public
as $$
  select e.fix_attempt_id, e.kind, e.status, e.label, e.detail, e.at
  from (
    select u.id
    from unnest(coalesce(p_attempt_ids, array[]::uuid[])) with ordinality as u(id, ord)
    where u.id is not null
    group by u.id
    order by min(u.ord)
    limit 200
  ) as attempt(id)
  cross join lateral (
    select fe.fix_attempt_id, fe.kind, fe.status, fe.label, fe.detail, fe.at
    from public.fix_events fe
    where fe.fix_attempt_id = attempt.id
      and fe.project_id = p_project_id
    order by fe.at desc
    limit least(greatest(coalesce(p_limit, 2000), 0), 2000)
  ) e
  order by e.at desc
  limit least(greatest(coalesce(p_limit, 2000), 0), 2000);
$$;

comment on function public.repo_activity_events(uuid, uuid[], integer) is
  'Stored fix_events for GET /v1/admin/repo/activity: one (fix_attempt_id, at) lookup per attempt, project_id required, newest event time first.';

revoke all on function public.repo_activity_events(uuid, uuid[], integer) from public, anon, authenticated;
grant execute on function public.repo_activity_events(uuid, uuid[], integer) to service_role;

notify pgrst, 'reload schema';
