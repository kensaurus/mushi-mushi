-- GET /v1/admin/repo/activity reads the stored events of the project's
-- newest fix attempts. The PostgREST shape
--   project_id = $p and fix_attempt_id = any($ids) order by at desc limit 2000
-- is planned from idx_fix_events_project_id: it reads the project's history
-- and then filters. That statement was cancelled (57014) under the 8s
-- statement timeout, and the route returned HTTP 500.
--
-- This function starts from the attempt ids (at most 200, the route's cap).
-- idx_fix_events_attempt (fix_attempt_id, at) is created with the table in
-- 20260422060000, so every deployment that has fix_events has it. Postgres
-- walks that btree backward for `at desc`. The project filter stays in the
-- lookup. One newest row is kept per attempt and replaced only after it is
-- emitted, so the newest p_limit rows (at most 2000) come back without
-- reading p_limit rows from every attempt.
--
-- No index is built here. A nonconcurrent build of the descending twin
-- idx_fix_events_attempt_at would block writes to fix_events for the whole
-- build; lock_timeout only bounds how long the migration waits to acquire
-- that lock. 20261111090100 may add the twin concurrently. This lookup does
-- not require it.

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
language plpgsql
stable
set search_path = public
as $fn$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 2000), 0), 2000);
  v_n integer;
  v_i integer;
  v_len integer;
  v_best integer;
  v_best_at timestamptz;
  v_best_id uuid;
  v_ids uuid[];
  v_eids uuid[];
  v_ats timestamptz[];
  v_labels text[];
  v_kinds text[];
  v_statuses text[];
  v_details text[];
  v_cur_at timestamptz;
  v_cur_id uuid;
  v_next_id uuid;
  v_next_at timestamptz;
  v_next_label text;
  v_next_kind text;
  v_next_status text;
  v_next_detail text;
begin
  if v_limit = 0 then
    return;
  end if;

  select coalesce(array_agg(s.id order by s.ord), '{}'),
         coalesce(array_agg(s.event_id order by s.ord), '{}'),
         coalesce(array_agg(s.at order by s.ord), '{}'),
         coalesce(array_agg(s.label order by s.ord), '{}'),
         coalesce(array_agg(s.kind order by s.ord), '{}'),
         coalesce(array_agg(s.status order by s.ord), '{}'),
         coalesce(array_agg(s.detail order by s.ord), '{}')
    into v_ids, v_eids, v_ats, v_labels, v_kinds, v_statuses, v_details
  from (
    select c.id, c.ord, h.event_id, h.at, h.label, h.kind, h.status, h.detail
    from (
      select u.id, min(u.ord) as ord
      from unnest(coalesce(p_attempt_ids, array[]::uuid[])) with ordinality as u(id, ord)
      where u.id is not null
      group by u.id
      order by min(u.ord)
      limit 200
    ) c
    left join lateral (
      select fe.id as event_id, fe.at, fe.label, fe.kind, fe.status, fe.detail
      from public.fix_events fe
      where fe.fix_attempt_id = c.id
        and fe.project_id = p_project_id
      order by fe.at desc, fe.id desc
      limit 1
    ) h on true
  ) s;

  v_len := coalesce(array_length(v_ats, 1), 0);
  for v_n in 1..v_limit loop
    v_best := null;
    v_best_at := null;
    v_best_id := null;
    for v_i in 1..v_len loop
      if v_ats[v_i] is null then
        continue;
      end if;
      if v_best is null
         or v_ats[v_i] > v_best_at
         or (v_ats[v_i] = v_best_at and v_eids[v_i] > v_best_id) then
        v_best := v_i;
        v_best_at := v_ats[v_i];
        v_best_id := v_eids[v_i];
      end if;
    end loop;
    exit when v_best is null;

    fix_attempt_id := v_ids[v_best];
    kind := v_kinds[v_best];
    status := v_statuses[v_best];
    label := v_labels[v_best];
    detail := v_details[v_best];
    at := v_ats[v_best];
    return next;

    v_cur_at := v_ats[v_best];
    v_cur_id := v_eids[v_best];
    select fe.id, fe.at, fe.label, fe.kind, fe.status, fe.detail
      into v_next_id, v_next_at, v_next_label, v_next_kind, v_next_status, v_next_detail
    from public.fix_events fe
    where fe.fix_attempt_id = v_ids[v_best]
      and fe.project_id = p_project_id
      and (fe.at < v_cur_at or (fe.at = v_cur_at and fe.id < v_cur_id))
    order by fe.at desc, fe.id desc
    limit 1;
    if found then
      v_eids[v_best] := v_next_id;
      v_ats[v_best] := v_next_at;
      v_labels[v_best] := v_next_label;
      v_kinds[v_best] := v_next_kind;
      v_statuses[v_best] := v_next_status;
      v_details[v_best] := v_next_detail;
    else
      v_eids[v_best] := null;
      v_ats[v_best] := null;
    end if;
  end loop;
end;
$fn$;

comment on function public.repo_activity_events(uuid, uuid[], integer) is
  'Stored fix_events for GET /v1/admin/repo/activity: one (fix_attempt_id, at) lookup at a time, project_id required, newest event time first, at most 2000 rows.';

revoke all on function public.repo_activity_events(uuid, uuid[], integer) from public, anon, authenticated;
grant execute on function public.repo_activity_events(uuid, uuid[], integer) to service_role;

notify pgrst, 'reload schema';
