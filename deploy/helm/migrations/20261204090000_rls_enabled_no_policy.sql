-- ============================================================================
-- 20261204090000_rls_enabled_no_policy
--
-- Supabase advisor lint 0008 (rls_enabled_no_policy): a public table has
-- row level security on and no policy. That is already deny-all for every
-- role without BYPASSRLS, which is how service-role-only tables in this
-- schema are meant to work. The advisor still lists them.
--
-- Add one RESTRICTIVE deny-all policy per such table (TO public,
-- USING false / WITH CHECK false), the same shape as jwks_cache and
-- mcp_oauth_*. service_role is unchanged (BYPASSRLS). Tables that already
-- have a policy are left alone. Idempotent: a second apply finds no
-- remaining tables.
--
-- Does not grant or revoke anything. Access stays what it was.
-- ============================================================================

DO $$
DECLARE
  rec record;
  n integer := 0;
BEGIN
  FOR rec IN
    SELECT c.relname AS tablename
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public'
       AND c.relkind IN ('r', 'p')
       AND c.relrowsecurity
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid
       )
     ORDER BY c.relname
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR ALL TO public USING (false) WITH CHECK (false)',
      'deny_all_' || rec.tablename,
      rec.tablename
    );
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'rls_enabled_no_policy: added deny-all policies on % table(s)', n;
END
$$;
