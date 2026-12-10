-- Review r5 (lead, on the owner's delegation, 2026-12-10): an app row (project_members) on an app
-- of a team the person is not on reads that app and never changes it, whatever the row's role.
-- Every app has a team (projects.organization_id is NOT NULL), so "not on the team" means no
-- organization_members row for the app's team.
--
-- Before: project_access_role answered owner_id → 'owner', else the team role, else the app
-- row's role. Someone with an 'admin' app row and no team role was 'admin' everywhere the role
-- is read (single checks, the several-apps check, Slack approvals, MCP tasks, plan rollouts).
-- After: the app row of someone not on the team answers 'viewer'. The owner still answers
-- 'owner'; anyone on the team keeps their team role (it already won the coalesce).
--
-- The same rule in the two sibling functions that read project_members.role:
--   - prompt_actor_role (prompt rollout approvals), the same shape as project_access_role;
--   - private.is_project_manager (RLS on project_members: who may add, change or remove app
--     rows): an owner/admin app row counts only for the app's owner or a team member above
--     viewer.
-- project_access_roles (plural) calls project_access_role, so it follows.
-- And the project_members insert/update policies (who may add or change an app row, latest
-- definition 20261209180200) keep their manager check and also need the new or changed row to be
-- 'viewer', or its user on the app's team, or the app to have no team: a manager cannot make an
-- outsider an admin, member or owner of one app (private.app_row_role_allowed). Deleting stays as
-- it was (managers, and anyone their own row).
--
-- Production when written (lead, 2026-12-10): no app rows of people off the team, no app owners
-- who are only team members, no active bound keys whose owner is only a team member: nothing
-- that works today changes. Safe to run twice. Grants are kept (CREATE OR REPLACE).
-- Tested in packages/server/src/__tests__/guest-app-rows-read-only.runtime.test.ts.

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
      -- Not on the app's team: the app row reads, never writes.
      (select case when p.organization_id is null then pm.role else 'viewer' end
         from public.project_members pm
        where pm.project_id = p.id
          and pm.user_id = p_user_id
        limit 1)
    )
  end
  from public.projects p
  where p.id = p_project_id
$$;

create or replace function public.prompt_actor_role(p_project_id uuid, p_actor uuid)
returns text
language sql
stable
security definer
set search_path = public
as $fn$
  select case
    when exists (select 1 from projects p where p.id = p_project_id and p.owner_id = p_actor) then 'owner'
    else coalesce(
      (select om.role
         from projects p
         join organization_members om on om.organization_id = p.organization_id and om.user_id = p_actor
        where p.id = p_project_id
        limit 1),
      -- Not on the app's team: the app row reads, never writes.
      (select case when p.organization_id is null then pm.role else 'viewer' end
         from project_members pm
         join projects p on p.id = pm.project_id
        where pm.project_id = p_project_id and pm.user_id = p_actor
        limit 1)
    )
  end
$fn$;

CREATE OR REPLACE FUNCTION private.is_project_manager(p_project_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.project_members pm
    JOIN public.projects p ON p.id = pm.project_id
    WHERE pm.project_id = p_project_id
      AND pm.user_id = (SELECT auth.uid())
      AND pm.role IN ('owner', 'admin')
      -- The app's owner, a team member above viewer, or an app with no team.
      AND (
        p.owner_id = pm.user_id
        OR p.organization_id IS NULL
        OR EXISTS (
          SELECT 1 FROM public.organization_members om
           WHERE om.organization_id = p.organization_id
             AND om.user_id = pm.user_id
             AND om.role <> 'viewer'
        )
      )
  );
$$;

-- An app row a manager may write: 'viewer' for anyone; another role only for someone on the
-- app's team (or on an app with no team). Security definer: the manager need not see the target's
-- team membership under RLS.
CREATE OR REPLACE FUNCTION private.app_row_role_allowed(p_project_id uuid, p_user_id uuid, p_role text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT p_role = 'viewer' OR EXISTS (
    SELECT 1
    FROM public.projects p
    WHERE p.id = p_project_id
      AND (
        p.organization_id IS NULL
        OR EXISTS (
          SELECT 1 FROM public.organization_members om
           WHERE om.organization_id = p.organization_id
             AND om.user_id = p_user_id
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION private.app_row_role_allowed(uuid, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.app_row_role_allowed(uuid, uuid, text) TO authenticated, service_role;

DROP POLICY IF EXISTS owners_insert_project_members ON public.project_members;
CREATE POLICY owners_insert_project_members ON public.project_members
  FOR INSERT TO authenticated
  WITH CHECK (private.is_project_manager(project_id) AND private.app_row_role_allowed(project_id, user_id, role));

DROP POLICY IF EXISTS owners_update_project_members ON public.project_members;
CREATE POLICY owners_update_project_members ON public.project_members
  FOR UPDATE TO authenticated
  USING (private.is_project_manager(project_id))
  WITH CHECK (private.is_project_manager(project_id) AND private.app_row_role_allowed(project_id, user_id, role));
