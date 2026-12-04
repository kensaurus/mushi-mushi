-- ============================================================================
-- 20261204010000_graphql_anon_select_sweep
--
-- Close Supabase advisor lint 0026 (pg_graphql_anon_table_exposed,
-- "Public Can See Object in GraphQL Schema").
--
-- pg_graphql introspection follows the caller's SELECT grants. If anon can
-- SELECT any column of a public table, view, materialized view or foreign
-- table, its name, columns and relationships appear at /graphql/v1 to anyone
-- with the public anon key. RLS hides rows, not that listing. Per-table
-- revokes since 20260511 left new objects (default privileges) and a few
-- leftover PUBLIC / column grants. This file finishes the job:
--
-- 1. Revoke table-level SELECT from anon on every public relation.
-- 2. On anything still visible (GRANT TO PUBLIC, or column-level SELECT),
--    revoke those too. If authenticated or service_role only held SELECT
--    through PUBLIC, grant it back to that role so signed-in and server
--    reads do not change.
-- 3. Stop default privileges handing SELECT on new tables to anon.
--
-- No first-party client reads public tables with the unsigned anon key.
-- Marketplace, leaderboard and roadmap go through service-role edge routes
-- (/v1/public/marketplace/*, GET /v1/public/roadmap/:slug). Console
-- supabase-js uses the user JWT (authenticated). Keep GRANT SELECT to
-- authenticated; lint 0027 stays accepted (DEPLOYMENT.md, ADR 0073).
--
-- Idempotent. service_role is not revoked. TRUNCATE / REFERENCES / TRIGGER /
-- MAINTAIN were already stripped by 20261202220200.
-- ============================================================================

set lock_timeout = '5s';

revoke select on all tables in schema public from anon;

do $$
declare
  rec record;
  cols text;
  had_auth boolean;
  had_service boolean;
  has_auth_role boolean := exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated');
  has_service_role boolean := exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role');
begin
  for rec in
    select n.nspname, c.relname, c.oid
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'v', 'm', 'f')
       and exists (
         select 1
           from pg_catalog.pg_attribute a
          where a.attrelid = c.oid
            and a.attnum > 0
            and not a.attisdropped
            and pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
       )
  loop
    had_auth := has_auth_role and pg_catalog.has_any_column_privilege('authenticated', rec.oid, 'SELECT');
    had_service := has_service_role and pg_catalog.has_any_column_privilege('service_role', rec.oid, 'SELECT');

    execute format('revoke select on table %I.%I from anon, public', rec.nspname, rec.relname);

    select string_agg(quote_ident(a.attname), ', ' order by a.attnum)
      into cols
      from pg_catalog.pg_attribute a
     where a.attrelid = rec.oid
       and a.attnum > 0
       and not a.attisdropped
       and pg_catalog.has_column_privilege('anon', rec.oid, a.attnum, 'SELECT');
    if cols is not null then
      execute format(
        'revoke select (%s) on table %I.%I from anon, public',
        cols, rec.nspname, rec.relname
      );
    end if;

    if had_auth and not pg_catalog.has_any_column_privilege('authenticated', rec.oid, 'SELECT') then
      execute format('grant select on table %I.%I to authenticated', rec.nspname, rec.relname);
    end if;
    if had_service and not pg_catalog.has_any_column_privilege('service_role', rec.oid, 'SELECT') then
      execute format('grant select on table %I.%I to service_role', rec.nspname, rec.relname);
    end if;
  end loop;
end
$$;

alter default privileges for role postgres in schema public
  revoke select on tables from anon;

do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'supabase_admin')
     and pg_catalog.pg_has_role(current_user, 'supabase_admin', 'member') then
    execute 'alter default privileges for role supabase_admin in schema public revoke select on tables from anon';
  else
    raise notice 'supabase_admin default privileges left as they are (current role is not a member)';
  end if;
end
$$;

do $$
declare
  leftover text;
begin
  select string_agg(c.relname, ', ' order by c.relname)
    into leftover
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'v', 'm', 'f')
     and exists (
       select 1
         from pg_catalog.pg_attribute a
        where a.attrelid = c.oid
          and a.attnum > 0
          and not a.attisdropped
          and pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
     );
  if leftover is not null then
    raise exception 'graphql_anon_select_sweep: anon can still SELECT %', leftover;
  end if;
end
$$;

notify pgrst, 'reload schema';
