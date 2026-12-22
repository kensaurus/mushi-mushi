-- Two single-column foreign keys, project_id → public.projects(id),
-- ON DELETE CASCADE NOT VALID, then VALIDATE CONSTRAINT.
-- The orphan check raises when a row names a project that is not in
-- public.projects. It does not delete those rows.
--
-- integration_health_history already cascades on project delete, and
-- integration_health_daily_apply then upserts integration_health_daily.
-- The DELETE/UPDATE branch skips a project that is no longer in
-- public.projects, so that upsert does not put the daily row back.
-- The INSERT/UPDATE branch is unchanged. The composite
-- (project_id, organization_id) key on project_group_members stays.
--
-- mcp_tool_invocations stays without a project foreign key. ADR 0090
-- keeps that call log after the project is gone.
--
-- Explicit transaction: Supabase CLI 3.x adds none. The foreign keys and
-- the trigger replacement commit together, so a failed VALIDATE cannot
-- leave the old delete upsert in place.

begin;

set lock_timeout = '5s';

do $$
declare
  orphans bigint;
begin
  select count(*) into orphans
    from public.integration_health_daily d
   where not exists (select 1 from public.projects p where p.id = d.project_id);
  if orphans > 0 then
    raise exception 'integration_health_daily has % rows whose project_id is not in public.projects', orphans;
  end if;

  select count(*) into orphans
    from public.project_group_members m
   where not exists (select 1 from public.projects p where p.id = m.project_id);
  if orphans > 0 then
    raise exception 'project_group_members has % rows whose project_id is not in public.projects', orphans;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_health_daily_project_id_fkey'
       and conrelid = 'public.integration_health_daily'::regclass
  ) then
    alter table public.integration_health_daily
      add constraint integration_health_daily_project_id_fkey
      foreign key (project_id) references public.projects (id)
      on delete cascade not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'project_group_members_project_id_fkey'
       and conrelid = 'public.project_group_members'::regclass
  ) then
    alter table public.project_group_members
      add constraint project_group_members_project_id_fkey
      foreign key (project_id) references public.projects (id)
      on delete cascade not valid;
  end if;
end $$;

alter table public.integration_health_daily
  validate constraint integration_health_daily_project_id_fkey;
alter table public.project_group_members
  validate constraint project_group_members_project_id_fkey;

create or replace function public.integration_health_daily_apply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('DELETE', 'UPDATE') then
    insert into public.integration_health_daily as d (project_id, kind, day, ok_count, total_count)
    select o.project_id, o.kind, (o.checked_at at time zone 'UTC')::date,
           -count(*) filter (where o.status = 'ok'), -count(*)
      from old_rows o
     where exists (select 1 from public.projects p where p.id = o.project_id)
     group by 1, 2, 3
    on conflict (project_id, kind, day) do update
      set ok_count = d.ok_count + excluded.ok_count,
          total_count = d.total_count + excluded.total_count;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    insert into public.integration_health_daily as d (project_id, kind, day, ok_count, total_count)
    select n.project_id, n.kind, (n.checked_at at time zone 'UTC')::date,
           count(*) filter (where n.status = 'ok'), count(*)
      from new_rows n
     group by 1, 2, 3
    on conflict (project_id, kind, day) do update
      set ok_count = d.ok_count + excluded.ok_count,
          total_count = d.total_count + excluded.total_count;
  end if;
  return null;
end;
$$;

commit;
