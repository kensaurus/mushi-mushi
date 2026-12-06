-- ============================================================
-- Project and report writes follow the organization policies only.
--
-- Three older owner-only write policies were made on the hosted database
-- outside any migration. Policies are permissive, so each one widened what
-- 20260428000300_org_access_policies decides:
--   projects  INSERT  projects_org_member_insert: owner or admin of the org
--   projects  UPDATE  projects_org_admin_update: owner or admin of the org,
--                     before and after the change
-- and reports have no client UPDATE path: report changes go through the API,
-- which writes an audit row for each one.
--
-- IF EXISTS: a database built from migrations never had them.
-- ============================================================

DROP POLICY IF EXISTS projects_owner_insert ON public.projects;
DROP POLICY IF EXISTS projects_owner_update ON public.projects;
DROP POLICY IF EXISTS reports_owner_update ON public.reports;
