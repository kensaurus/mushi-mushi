-- ============================================================================
-- 20261218352000_second_step_policies_2_of_4.sql: ADR 0093, amended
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
       and (hashtext(c.relname::text) & 3) = 1
     order by c.relname
  loop
    perform public.require_second_step(t);
  end loop;
end $$;
