-- ============================================================
-- project_members write policies without a query on project_members.
--
-- The insert, update and delete policies from
-- 20260418000350_schema_drift_project_members looked up the caller's own
-- owner/admin row in project_members itself. Postgres refuses a policy that
-- reads its own table (42P17 "infinite recursion detected in policy"), so any
-- signed-in write that reached those policies failed with an error instead of
-- an answer, including the owner row the invoker trigger
-- seed_project_member_for_owner adds when a signed-in user creates a project.
--
-- The same check now runs in private.is_project_manager, a security definer
-- that reads project_members without row level security. The rules are
-- unchanged: the write policies name an owner or admin of the project, or
-- the member themselves for a removal; members_read_project_members (each
-- caller reads only its own row) still limits which rows an update or
-- delete reaches. Team changes go through the API with the service role.
-- ============================================================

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
    WHERE pm.project_id = p_project_id
      AND pm.user_id = (SELECT auth.uid())
      AND pm.role IN ('owner', 'admin')
  );
$$;

REVOKE ALL ON FUNCTION private.is_project_manager(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.is_project_manager(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS owners_insert_project_members ON public.project_members;
CREATE POLICY owners_insert_project_members ON public.project_members
  FOR INSERT TO authenticated
  WITH CHECK (private.is_project_manager(project_id));

DROP POLICY IF EXISTS owners_update_project_members ON public.project_members;
CREATE POLICY owners_update_project_members ON public.project_members
  FOR UPDATE TO authenticated
  USING (private.is_project_manager(project_id))
  WITH CHECK (private.is_project_manager(project_id));

DROP POLICY IF EXISTS owners_or_self_delete_project_members ON public.project_members;
CREATE POLICY owners_or_self_delete_project_members ON public.project_members
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()) OR private.is_project_manager(project_id));
