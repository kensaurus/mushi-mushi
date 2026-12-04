-- ============================================================================
-- 20261204090000_rls_enabled_no_policy
--
-- Supabase advisor lint 0008 (rls_enabled_no_policy): a public table has
-- row level security on and no policy. That is already deny-all for every
-- role without BYPASSRLS, which is how service-role-only tables in this
-- schema are meant to work. The advisor still lists them.
--
-- Add one PERMISSIVE policy per such table (TO public, USING false /
-- WITH CHECK false). Permissive policies combine with OR, so this keeps
-- the default denial and a later permissive policy can grant access. A
-- restrictive USING (false) would veto that later grant. service_role is
-- unchanged (BYPASSRLS). Tables that already have a policy are left
-- alone. Idempotent: a second apply finds no remaining tables.
--
-- CREATE POLICY takes an exclusive lock and holds it until this
-- transaction ends. lock_timeout is transaction-local so a busy table
-- aborts the migration (it can be retried) instead of stalling tables
-- this loop already locked. The setting ends with the transaction.
--
-- Does not grant or revoke anything. Access stays what it was.
-- ============================================================================

set local lock_timeout = '5s';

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
      'CREATE POLICY %I ON public.%I AS PERMISSIVE FOR ALL TO public USING (false) WITH CHECK (false)',
      'deny_all_' || rec.tablename,
      rec.tablename
    );
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'rls_enabled_no_policy: added deny-all policies on % table(s)', n;
END
$$;
