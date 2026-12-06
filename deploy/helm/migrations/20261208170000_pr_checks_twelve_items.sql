-- =============================================================================
-- Migration: 20261208170000_pr_checks_twelve_items
-- Purpose:   Release 8 fix (pipeline-rethink, 2026-12-06). Mushi's check now
--            has up to 11 items in ring 0 (screens, design rules,
--            comprehension, destructive, CI config, facts, folded fixes,
--            policies, migrations, tests, API contract), and pr-check-db.ts
--            stores up to PR_CHECK_MAX_ITEMS = 12. The table still allowed 10,
--            so the write failed and the check never finished on GitHub.
--            Schema only: widens one CHECK on public.pr_checks to 12 items.
--            Every existing row has at most 10 items, so validation passes.
--
-- Verify:
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conrelid = 'public.pr_checks'::regclass and conname = 'pr_checks_checks_shape';
--   -- CHECK (jsonb_typeof(checks) = 'array' AND jsonb_array_length(checks) <= 12)
--
-- Rollback (only while no row has more than 10 items):
--   alter table public.pr_checks drop constraint if exists pr_checks_checks_shape;
--   alter table public.pr_checks add constraint pr_checks_checks_check
--     check (jsonb_typeof(checks) = 'array' and jsonb_array_length(checks) <= 10);
-- =============================================================================

do $$
declare
  c record;
begin
  if to_regclass('public.pr_checks') is null then
    return;
  end if;
  -- The original limit is an inline column check (auto-named); drop it by what it says.
  for c in
    select conname from pg_constraint
     where conrelid = 'public.pr_checks'::regclass and contype = 'c'
       and conname <> 'pr_checks_checks_shape'
       and pg_get_constraintdef(oid) like '%jsonb_array_length(checks)%'
  loop
    execute format('alter table public.pr_checks drop constraint %I', c.conname);
  end loop;
  alter table public.pr_checks drop constraint if exists pr_checks_checks_shape;
  alter table public.pr_checks add constraint pr_checks_checks_shape
    check (jsonb_typeof(checks) = 'array' and jsonb_array_length(checks) <= 12);
end $$;
