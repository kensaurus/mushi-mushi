-- ============================================================================
-- 20261204010000_drop_pg_graphql
--
-- Close Supabase advisor 0027 (pg_graphql_authenticated_table_exposed,
-- "Signed-In Users Can See Object in GraphQL Schema") and its anon twin
-- 0026. The lint fires while pg_graphql is installed and a client role can
-- SELECT a public table. Members keep SELECT for PostgREST (ADR 0073). This
-- project never calls /graphql/v1, so dropping the extension hides every
-- table from GraphQL without revoking those grants.
--
-- CASCADE drops graphql.resolve dependents (graphql_public.graphql). The
-- graphql_public schema is recreated empty so PostgREST configs that still
-- list it (config.toml, docker-compose PGRST_DB_SCHEMAS, hosted API settings)
-- keep loading.
-- ============================================================================

set lock_timeout = '5s';

drop extension if exists pg_graphql cascade;

create schema if not exists graphql_public;
grant usage on schema graphql_public to anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_graphql') then
    raise exception 'drop_pg_graphql: pg_graphql is still installed';
  end if;
end
$$;

notify pgrst, 'reload schema';
