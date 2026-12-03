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
--    REFERENCES, TRIGGER and (Postgres 17+) MAINTAIN on every public table.
--    TRUNCATE ignores RLS. MAINTAIN allows VACUUM, ANALYZE, CLUSTER, REINDEX,
--    REFRESH MATERIALIZED VIEW and LOCK TABLE in any mode. REFERENCES and
--    TRIGGER only matter for DDL, which clients cannot run (no CREATE on the
--    schema). PostgREST exposes none of them. Revoke them on every table and
--    view, and from the default privileges so new tables do not get them.
--
-- service_role is untouched. Every statement is idempotent, and each is
-- reversible with the matching GRANT. MAINTAIN is skipped before Postgres 17,
-- where the privilege does not exist.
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

do $$
declare
  privs text := case when current_setting('server_version_num')::int >= 170000
                     then 'truncate, references, trigger, maintain'
                     else 'truncate, references, trigger' end;
begin
  execute format('revoke %s on all tables in schema public from anon, authenticated', privs);
  execute format('alter default privileges for role postgres in schema public revoke %s on tables from anon, authenticated', privs);
  -- Tables created by supabase_admin get its default privileges. Only a
  -- member of that role may change them; on hosted Supabase postgres is not.
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'supabase_admin')
     and pg_catalog.pg_has_role(current_user, 'supabase_admin', 'member') then
    execute format('alter default privileges for role supabase_admin in schema public revoke %s on tables from anon, authenticated', privs);
  else
    raise notice 'supabase_admin default privileges left as they are (current role is not a member)';
  end if;
end
$$;

-- Verify: no client role keeps TRUNCATE, REFERENCES, TRIGGER or MAINTAIN on
-- a public table or view, no new table would get them, no client privilege
-- is left on the three tables, and service_role still has full access there.
do $$
declare
  has_maintain boolean := current_setting('server_version_num')::int >= 170000;
  leftover integer;
begin
  select count(*) into leftover
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   cross join (values ('anon'), ('authenticated')) as r(rolname)
   cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) as v(priv)
   where n.nspname = 'public'
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and case when v.priv = 'MAINTAIN' and not has_maintain then false
              else pg_catalog.has_table_privilege(r.rolname, c.oid, v.priv) end;
  if leftover > 0 then
    raise exception 'client_table_grants: % client TRUNCATE/REFERENCES/TRIGGER/MAINTAIN grants remain', leftover;
  end if;
  -- Default privileges: postgres's entry for tables in public must not hand a
  -- client role D (TRUNCATE), x (REFERENCES), t (TRIGGER) or m (MAINTAIN).
  select count(*) into leftover
    from pg_catalog.pg_default_acl d
   cross join lateral aclexplode(d.defaclacl) a
   where d.defaclnamespace = 'public'::regnamespace
     and d.defaclrole = 'postgres'::regrole
     and d.defaclobjtype = 'r'
     and a.grantee in (select oid from pg_catalog.pg_roles where rolname in ('anon', 'authenticated'))
     and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN');
  if leftover > 0 then
    raise exception 'client_table_grants: postgres default privileges still give a client role % such grants', leftover;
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
