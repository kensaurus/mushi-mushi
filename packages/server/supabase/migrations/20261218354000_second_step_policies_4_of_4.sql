-- ============================================================================
-- 20261218354000_second_step_policies_4_of_4.sql: ADR 0093, amended
--
-- Puts the second_step_required policy (20261218350000) on a quarter of the
-- public tables. Restrictive, so it can only take rows away, and only from a
-- one-step session of a person who needs the second step. Each quarter is its own
-- transaction with a 2 second lock limit: if a table is busy it fails, changes
-- nothing, and can be run again. Run again, it finds nothing left to do.
--
-- ROLLBACK: drop policy second_step_required on the same tables.
-- ============================================================================

set lock_timeout = '2s';

do $$
declare
  t regclass;
begin
  for t in
    select c.oid::regclass
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and c.relrowsecurity
       and (hashtext(c.relname::text) & 3) = 3
     order by c.relname
  loop
    perform public.require_second_step(t);
  end loop;
end $$;

-- All four are in: no table that signed-in people can reach may be without it.
do $$
declare
  missing text;
begin
  select string_agg(c.relname, ', ' order by c.relname) into missing
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and (c.relrowsecurity
          or has_table_privilege('authenticated', c.oid, 'select')
          or has_table_privilege('authenticated', c.oid, 'insert')
          or has_table_privilege('authenticated', c.oid, 'update')
          or has_table_privilege('authenticated', c.oid, 'delete'))
     and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = c.oid and p.polname = 'second_step_required' and not p.polpermissive);
  if missing is not null then
    raise exception 'without second_step_required: %', missing;
  end if;
end $$;
