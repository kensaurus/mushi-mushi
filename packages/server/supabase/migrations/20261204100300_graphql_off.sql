-- =============================================================================
-- Turn off Supabase's GraphQL API (pg_graphql).
--
-- Mushi Mushi serves its data through its own API and the Data API; nothing
-- calls /graphql/v1. With pg_graphql on, every table anon or signed-in users
-- may select is listed in the GraphQL schema for them (the advisor's
-- pg_graphql_anon_table_exposed and pg_graphql_authenticated_table_exposed).
-- Row level security and the Data API are unchanged. On Supabase, dropping it
-- leaves a placeholder graphql_public.graphql that answers that GraphQL is off.
--
-- Idempotent; a no-op where pg_graphql is not installed.
-- =============================================================================

drop extension if exists pg_graphql;
