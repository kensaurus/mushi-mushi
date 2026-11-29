-- BL-257 (2026-11-29): one call for the project access check.
--
-- api/shared.ts `readProjectAccess` read projects (owner + organization),
-- then organization_members, then project_members: two or three PostgREST
-- calls per check, ~12.4k projects + ~12.4k organization_members calls a day
-- on 2026-11-28 even with the 30 s per-worker cache. This function answers
-- the same question, in the same priority order, in one call:
--
--   1. projects.owner_id = user          -> 'owner'
--   2. organization_members row          -> its role
--   3. project_members row               -> its role
--   otherwise (or no such project)       -> null
--
-- Additive and service-role only: the edge functions call it with the
-- service key (RLS does not apply to that role either way), and the code falls
-- back to the three reads while this function is missing (PGRST202).

set lock_timeout = '5s';

create or replace function public.project_access_role(p_user_id uuid, p_project_id uuid)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when p.owner_id = p_user_id then 'owner'
    else coalesce(
      (select om.role
         from public.organization_members om
        where om.organization_id = p.organization_id
          and om.user_id = p_user_id
        limit 1),
      (select pm.role
         from public.project_members pm
        where pm.project_id = p.id
          and pm.user_id = p_user_id
        limit 1)
    )
  end
  from public.projects p
  where p.id = p_project_id
$$;

comment on function public.project_access_role(uuid, uuid) is
  'BL-257: the caller''s role on a project (owner > organization member > project member), null when none. One call for api/shared.ts readProjectAccess.';

revoke all on function public.project_access_role(uuid, uuid) from public, anon, authenticated;
grant execute on function public.project_access_role(uuid, uuid) to service_role;
