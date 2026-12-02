-- ============================================================================
-- 20261202220200_client_table_grants
--
-- Trim client (anon, authenticated) table privileges that no client request
-- uses (ADR 0090 follow-up, SOC 2 CC6.1).
--
-- 1. Three tables have RLS on and no policy, so every client read and write
--    was already denied or matched no rows, but they still carried the
--    default client grants. Only service-role code reads or writes them.
--    Revoke every client privilege so the CC6.1 evidence reads them as
--    server-only.
--
-- 2. Supabase's default grants give anon and authenticated TRUNCATE,
--    REFERENCES and TRIGGER on every public table. TRUNCATE ignores RLS;
--    REFERENCES and TRIGGER only matter for DDL, which clients cannot run
--    (no CREATE on the schema). PostgREST exposes none of the three. Revoke
--    them on every table and view, and from the default privileges so new
--    tables do not get them.
--
-- service_role is untouched. Every statement is idempotent, and each is
-- reversible with the matching GRANT.
-- ============================================================================

do $$
declare
  t text;
begin
  foreach t in array array['console_knowledge_chunks', 'linear_oauth_states', 'wallet_debit_dead_letters'] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on table public.%I from anon, authenticated', t);
    end if;
  end loop;
end
$$;

revoke truncate, references, trigger on all tables in schema public from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;

-- Tables created by supabase_admin get its default privileges. Only a member
-- of that role may change them; on hosted Supabase postgres is not one.
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'supabase_admin')
     and pg_catalog.pg_has_role(current_user, 'supabase_admin', 'member') then
    execute 'alter default privileges for role supabase_admin in schema public '
         || 'revoke truncate, references, trigger on tables from anon, authenticated';
  else
    raise notice 'supabase_admin default privileges left as they are (current role is not a member)';
  end if;
end
$$;

-- Verify: no client role keeps TRUNCATE, REFERENCES or TRIGGER on a public
-- table, and service_role still has full access to the three tables.
do $$
declare
  leftover integer;
begin
  select count(*) into leftover
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   cross join (values ('anon'), ('authenticated')) as r(rolname)
   cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as v(priv)
   where n.nspname = 'public'
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and pg_catalog.has_table_privilege(r.rolname, c.oid, v.priv);
  if leftover > 0 then
    raise exception 'client_table_grants: % client TRUNCATE/REFERENCES/TRIGGER grants remain', leftover;
  end if;
  select count(*) into leftover
    from unnest(array['console_knowledge_chunks', 'linear_oauth_states', 'wallet_debit_dead_letters']) as t(name)
   cross join (values ('anon'), ('authenticated')) as r(rolname)
   where to_regclass('public.' || t.name) is not null
     and pg_catalog.has_table_privilege(r.rolname, to_regclass('public.' || t.name), 'SELECT,INSERT,UPDATE,DELETE');
  if leftover > 0 then
    raise exception 'client_table_grants: a client role still holds a privilege on a server-only table';
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    select count(*) into leftover
      from unnest(array['console_knowledge_chunks', 'linear_oauth_states', 'wallet_debit_dead_letters']) as t(name)
     where to_regclass('public.' || t.name) is not null
       and not pg_catalog.has_table_privilege('service_role', to_regclass('public.' || t.name), 'SELECT,INSERT,UPDATE,DELETE');
    if leftover > 0 then
      raise exception 'client_table_grants: service_role lost access to a server-only table';
    end if;
  end if;
end
$$;
