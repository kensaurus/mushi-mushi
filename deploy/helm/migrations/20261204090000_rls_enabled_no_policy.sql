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
-- transaction ends. The five-second lock_timeout is set inside the DO
-- block and restored to its previous value before the block ends. A
-- transaction-local setting placed before this block does not apply when
-- a runner autocommits each statement, so the loop would wait on a busy
-- table while holding locks it already took. A timeout aborts the
-- migration; it can be retried. A surrounding transaction keeps the
-- timeout it had.
--
-- Does not grant or revoke anything. Access stays what it was.
-- ============================================================================

DO $$
DECLARE
  rec record;
  n integer := 0;
  prev_lock_timeout text;
BEGIN
  prev_lock_timeout := current_setting('lock_timeout');
  PERFORM set_config('lock_timeout', '5s', true);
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
  PERFORM set_config('lock_timeout', prev_lock_timeout, true);
  RAISE NOTICE 'rls_enabled_no_policy: added deny-all policies on % table(s)', n;
END
$$;
