-- ============================================================
-- Objects that exist on the hosted database but that no migration made
-- (Security, "Made outside your migrations"). Each is removed or written
-- down here, so a database built from migrations matches the hosted one.
--
-- Removed:
--   *_service_role_all on six tables: TO service_role, which bypasses row
--     level security, so they never applied. Member and org read policies
--     stay on every one of those tables.
--   project_settings.settings_owner_select: clients have no grant on the
--     table; org_member_select stays.
--   projects.projects_owner_select: projects_org_member_read covers it
--     (every project owner is an owner or admin member of its org).
--   storage.objects.screenshots_service_insert: TO service_role, so it never
--     applied either. Storage owns that table; where this role may not drop
--     its policies the drop is skipped with a notice.
--   public.execute_sql(text): a security definer that runs SQL text. No code
--     calls it, and only postgres and service_role could execute it.
-- Written down (kept):
--   project_api_keys.api_keys_owner_select: owners list their key metadata;
--   column grants keep key_hash out of reach (20261204400000).
--
-- IF EXISTS / IF NOT EXISTS: a database built from migrations never had them.
-- ============================================================

DROP POLICY IF EXISTS fix_dispatch_service_role_all ON public.fix_dispatch_jobs;
DROP POLICY IF EXISTS billing_customers_service_role_all ON public.billing_customers;
DROP POLICY IF EXISTS billing_subs_service_role_all ON public.billing_subscriptions;
DROP POLICY IF EXISTS fix_coord_service_role_all ON public.fix_coordinations;
DROP POLICY IF EXISTS project_repos_service_role_all ON public.project_repos;
DROP POLICY IF EXISTS usage_events_service_role_all ON public.usage_events;
DROP POLICY IF EXISTS settings_owner_select ON public.project_settings;
DROP POLICY IF EXISTS projects_owner_select ON public.projects;

-- storage-policy:begin
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS screenshots_service_insert ON storage.objects';
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'storage.objects.screenshots_service_insert left in place: this role does not own storage.objects';
END;
$$;
-- storage-policy:end

DROP FUNCTION IF EXISTS public.execute_sql(text);

DROP POLICY IF EXISTS api_keys_owner_select ON public.project_api_keys;
CREATE POLICY api_keys_owner_select ON public.project_api_keys
  FOR SELECT TO authenticated
  USING (project_id IN (SELECT projects.id FROM public.projects WHERE projects.owner_id = (SELECT auth.uid())));
