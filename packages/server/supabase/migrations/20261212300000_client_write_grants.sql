-- 20261212300000_client_write_grants
--
-- The API writes the database (service role). Signed-in browsers write two
-- tables themselves: report_comments and report_presence (apps/admin/src/lib).
-- This makes the grants say the same:
--   1. anon and authenticated keep no write grant on any other public table;
--   2. a new table starts without one (default privileges);
--   3. reads, policies, functions and the service role are unchanged.
-- client-write-grants.test.ts holds the allow-list: a table a browser should
-- write is added there with its reason, next to a migration that grants it.
--
-- Rollback for one table: grant insert, update, delete on public.<table> to authenticated;
-- For new tables: alter default privileges for role postgres in schema public
--   grant insert, update, delete on tables to anon, authenticated;
set lock_timeout = '3s';

-- One block, so the console's two tables are never without their grant.
do $$
declare
  v_left text;
begin
  revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated;
  grant insert, update, delete on public.report_comments, public.report_presence to authenticated;
  alter default privileges for role postgres in schema public
    revoke insert, update, delete, truncate on tables from anon, authenticated;

  select string_agg(distinct c.relname || ' (' || r.role || ')', ', ')
    into v_left
    from pg_class c
    cross join (values ('anon'), ('authenticated')) as r(role)
   where c.relnamespace = 'public'::regnamespace
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and (has_any_column_privilege(r.role, c.oid, 'INSERT')
       or has_any_column_privilege(r.role, c.oid, 'UPDATE')
       or has_table_privilege(r.role, c.oid, 'DELETE'))
     and not (r.role = 'authenticated' and c.relname in ('report_comments', 'report_presence'));
  if v_left is not null then
    raise exception 'client write grants remain: %', v_left;
  end if;
end $$;

reset lock_timeout;
