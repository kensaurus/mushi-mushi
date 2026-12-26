-- =============================================================================
-- Way back for 20261227130000_ci_upkeep_looks (ADR 0162). Never runs by itself.
--
-- 1. Put all functions back on the version before.
-- 2. Run this file by hand, in ONE transaction.
--
-- IT DELETES what the looks stored: the lists on gate 'ci_upkeep', the answers "useful" and "not useful",
-- the file hashes of commits, and whether a job came from a fork. Nothing else is touched.
-- To only stop the looks, this file is not needed:
--   update public.project_settings set ci_upkeep_enabled = false where ci_upkeep_enabled;
-- =============================================================================
begin;
set local lock_timeout = '5s';

delete from public.gate_runs where gate = 'ci_upkeep';
alter table public.project_settings drop column if exists ci_upkeep_enabled;
alter table public.ci_jobs drop column if exists from_fork;
drop table if exists public.ci_upkeep_answers;
drop table if exists public.ci_commit_trees;

do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.gate_runs'::regclass and conname = 'gate_runs_gate_check';
  if v_def is null then
    raise exception 'gate_runs_gate_check not found; refusing to guess the allowed values';
  end if;
  alter table public.gate_runs drop constraint gate_runs_gate_check;
  execute format('alter table public.gate_runs add constraint gate_runs_gate_check check (gate = any (array[%s]::text[]))',
    (select string_agg(quote_literal(x), ', ' order by x)
       from (select distinct m[1] as x from regexp_matches(v_def, '''([^'']+)''', 'g') as m) l
      where x <> 'ci_upkeep'));
end $$;

notify pgrst, 'reload schema';
commit;

-- Then take the row of this migration out of supabase_migrations.schema_migrations, so it can be applied again.
