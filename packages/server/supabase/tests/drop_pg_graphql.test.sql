-- pg_graphql dropped (migration 20261204010000, advisor 0027).
-- Run after migrations, as a superuser:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/drop_pg_graphql.test.sql
--
-- 1. pg_graphql is not installed, so signed-in users cannot see public
--    tables in a GraphQL schema.
-- 2. graphql_public still exists so PostgREST schema lists that include it
--    keep loading.

BEGIN;

DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_graphql') THEN
    RAISE EXCEPTION 'FAIL 1: pg_graphql is still installed';
  END IF;
  RAISE NOTICE 'PASS 1: pg_graphql is not installed';
END
$check$;

DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'graphql_public') THEN
    RAISE EXCEPTION 'FAIL 2: graphql_public schema is missing';
  END IF;
  RAISE NOTICE 'PASS 2: graphql_public schema still exists';
END
$check$;

ROLLBACK;
