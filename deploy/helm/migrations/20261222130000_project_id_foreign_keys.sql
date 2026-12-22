-- =============================================================================
-- 20261222130000_project_id_foreign_keys
--
-- Two tables held project_id with no foreign key of their own to projects, so
-- nothing removed their rows with the project (security check tenant_no_root_fk):
--
--   integration_health_daily   per-day probe counts. Deleting a project left them.
--   project_group_members      had only (project_id, organization_id) -> projects,
--                              which already cascades. The plain key says the same
--                              thing where the check, and a reader, looks for it.
--
-- Two tables stay without one on purpose:
--   mcp_tool_invocations       the call log outlives its project (ADR 0090).
--   trace_deletions            deleting an app must not drop the list of traces
--                              still to delete (20261218230000).
--
-- integration_health_daily is kept by a trigger on integration_health_history.
-- Deleting a project cascades to the history rows, and the trigger then wrote a
-- negative count for the project that had just gone. With the key in place that
-- insert fails, and the whole delete with it. So the function changes first, and
-- everything here is one transaction: the key never exists without it.
--
-- A row that names a missing project stops the migration. Nothing is deleted.
--
-- Rollback:
--   alter table public.integration_health_daily drop constraint if exists integration_health_daily_project_id_fkey;
--   alter table public.project_group_members drop constraint if exists project_group_members_project_id_fkey;
--   (the function may stay: without the key it only skips projects that are gone)
--
-- Verification (after apply), two rows, both convalidated:
--   select conrelid::regclass, convalidated, pg_get_constraintdef(oid) from pg_constraint
--    where conname in ('integration_health_daily_project_id_fkey', 'project_group_members_project_id_fkey');
-- Behaviour: packages/server/supabase/tests/project_id_foreign_keys.test.sql
-- =============================================================================

-- Explicit transaction: Supabase CLI 3.x adds none.
begin;
set local lock_timeout = '5s';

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
      -- The project itself is being deleted: its daily rows go with it.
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

revoke execute on function public.integration_health_daily_apply() from public, anon, authenticated;

do $$
declare
  v_table text;
  v_orphans bigint;
begin
  foreach v_table in array array['integration_health_daily', 'project_group_members'] loop
    execute format('select count(*) from public.%I t where not exists (select 1 from public.projects p where p.id = t.project_id)', v_table)
      into v_orphans;
    if v_orphans > 0 then
      raise exception '% has % rows whose project_id names no project. Look at them first; this migration deletes nothing.', v_table, v_orphans;
    end if;
    if not exists (
      select 1 from pg_constraint
       where conrelid = format('public.%I', v_table)::regclass and conname = v_table || '_project_id_fkey'
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (project_id) references public.projects (id) on delete cascade not valid',
        v_table, v_table || '_project_id_fkey');
    end if;
    execute format('alter table public.%I validate constraint %I', v_table, v_table || '_project_id_fkey');
  end loop;
end $$;

commit;
