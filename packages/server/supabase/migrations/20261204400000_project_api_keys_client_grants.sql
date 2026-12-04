-- ============================================================================
-- 20261204400000_project_api_keys_client_grants
--
-- API keys are made only by the server (ADR 0088 / 0090): the console's
-- "Create key" route, the CLI sign-in and the MCP OAuth exchange. Each of
-- them checks the caller's role, picks the scopes it may hand out, and writes
-- an audit row. No client (console, CLI, SDK, web) writes this table
-- directly, and none reads key_hash.
--
-- 1. Drop the owner insert policy if a database has one (it was never part of
--    a migration), so a key row can only come from the server routes.
-- 2. Revoke every client privilege on the table (insert, update, delete,
--    truncate, references, trigger, and select on all columns).
-- 3. Give authenticated back SELECT on every column but key_hash, so the
--    owner read policy keeps working for key metadata, and the stored hash
--    of a key never reaches a client.
--
-- service_role is untouched. Every statement is idempotent. Reverse with
-- `grant select (key_hash) on public.project_api_keys to authenticated`
-- (not recommended).
-- ============================================================================

drop policy if exists api_keys_owner_insert on public.project_api_keys;

revoke all on table public.project_api_keys from anon, authenticated;

do $$
declare
  cols text;
begin
  select string_agg(format('%I', a.attname), ', ' order by a.attnum)
    into cols
    from pg_catalog.pg_attribute a
   where a.attrelid = 'public.project_api_keys'::regclass
     and a.attnum > 0
     and not a.attisdropped
     and a.attname <> 'key_hash';
  execute format('grant select (%s) on table public.project_api_keys to authenticated', cols);
end
$$;

-- Verify: no client write path, no insert policy, key_hash closed to clients,
-- service_role keeps full access.
do $$
declare
  leftover integer;
begin
  select count(*) into leftover
    from (values ('anon'), ('authenticated')) as r(rolname)
   cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as v(priv)
   where pg_catalog.has_table_privilege(r.rolname, 'public.project_api_keys', v.priv);
  if leftover > 0 then
    raise exception 'project_api_keys_client_grants: % client write privileges remain', leftover;
  end if;
  if pg_catalog.has_column_privilege('anon', 'public.project_api_keys', 'key_hash', 'SELECT')
     or pg_catalog.has_column_privilege('authenticated', 'public.project_api_keys', 'key_hash', 'SELECT') then
    raise exception 'project_api_keys_client_grants: a client role can still read key_hash';
  end if;
  if exists (select 1 from pg_catalog.pg_policies
              where schemaname = 'public' and tablename = 'project_api_keys'
                and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')) then
    raise exception 'project_api_keys_client_grants: a client write policy remains';
  end if;
  if not pg_catalog.has_table_privilege('service_role', 'public.project_api_keys', 'SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'project_api_keys_client_grants: service_role lost access';
  end if;
end
$$;
