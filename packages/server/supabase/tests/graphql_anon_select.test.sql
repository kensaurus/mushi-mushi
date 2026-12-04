-- GraphQL anon SELECT (migration 20261204010000, lint 0026).
-- Run after migrations, as a superuser:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/graphql_anon_select.test.sql
--
-- 1. No public table, view, materialized view or foreign table lets anon
--    SELECT any column (the check splinter lint 0026 uses).
-- 2. A table created now by postgres does not grant SELECT to anon, and
--    still grants SELECT to authenticated.

BEGIN;

DO $check$
DECLARE
  leftover text;
BEGIN
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO leftover
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relkind IN ('r', 'v', 'm', 'f')
     AND EXISTS (
       SELECT 1
         FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = c.oid
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
     );
  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL 1: anon can SELECT %', leftover;
  END IF;
  RAISE NOTICE 'PASS 1: no public object is selectable by anon';
END
$check$;

SET LOCAL ROLE postgres;
CREATE TABLE public.gql_anon_new_table (id int);
RESET ROLE;

DO $check$
BEGIN
  IF pg_catalog.has_any_column_privilege('anon', 'public.gql_anon_new_table'::regclass, 'SELECT') THEN
    RAISE EXCEPTION 'FAIL 2a: a new table gives anon SELECT';
  END IF;
  IF NOT pg_catalog.has_any_column_privilege('authenticated', 'public.gql_anon_new_table'::regclass, 'SELECT') THEN
    RAISE EXCEPTION 'FAIL 2b: a new table lost authenticated SELECT';
  END IF;
  RAISE NOTICE 'PASS 2: new tables grant SELECT to authenticated, not anon';
END
$check$;

ROLLBACK;
