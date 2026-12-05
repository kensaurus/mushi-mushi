-- =============================================================================
-- mushi_accessible_project_ids(uuid): every project a user can see, in one round trip
--
-- accessibleProjectIds (_shared/project-access.ts) answered "which projects can this user
-- see?" with 3-4 PostgREST reads (projects by owner, project_members, organization_members,
-- then the organizations' projects) on almost every admin call. On 2026-12-05 those tables
-- were about 10k of 80k REST calls in 23 minutes before the database ran out of memory.
--
-- This function returns the same union in one query: projects the user owns, projects they
-- are a member of, and every project of the organizations they belong to. It reads live
-- rows every time (no cache), so a removed member loses access on the very next request.
-- It returns one uuid[] (not a set of rows) so PostgREST's max_rows cap cannot cut it.
--
-- Only the service role may call it; the edge functions call it with the service client
-- after authenticating the user. Code falls back to the old reads until this is applied.
--
-- ROLLBACK: drop function if exists public.mushi_accessible_project_ids(uuid);
-- Verify after apply:
--   select count(*) from pg_proc where proname = 'mushi_accessible_project_ids';            -- 1
--   select has_function_privilege('anon', 'public.mushi_accessible_project_ids(uuid)', 'execute');  -- false
-- =============================================================================

create or replace function public.mushi_accessible_project_ids(p_user uuid)
returns uuid[]
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(array_agg(distinct id), '{}'::uuid[])
  from (
    select p.id from public.projects p where p.owner_id = p_user
    union
    select pm.project_id from public.project_members pm where pm.user_id = p_user
    union
    select p.id
      from public.projects p
      join public.organization_members om on om.organization_id = p.organization_id
     where om.user_id = p_user
  ) visible(id)
$$;

revoke all on function public.mushi_accessible_project_ids(uuid) from public;
revoke all on function public.mushi_accessible_project_ids(uuid) from anon, authenticated;
grant execute on function public.mushi_accessible_project_ids(uuid) to service_role;

comment on function public.mushi_accessible_project_ids(uuid) is
  'Projects a user can see (owned, project member, organization member), one round trip, never cached. Service role only.';
