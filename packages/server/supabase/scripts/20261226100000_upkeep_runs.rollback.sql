-- =============================================================================
-- Way back for 20261226100000_upkeep_runs (ADR 0161). Never runs by itself.
--
-- 1. Merge or close the open pull requests of upkeep runs: the version before knows them only as fixes, so its
--    merge queue, "Decide for me" and repair agents would work on them.
-- 2. Put all functions back on the version before.
-- 3. Run this file by hand, in ONE transaction. The other way round, the list of skill runs, their start,
--    stop and cron fail until the functions are back.
--
-- IT DELETES what upkeep stored: runs of kind 'upkeep', their jobs, claims of kind 'upkeep' and the lists on
-- gate 'upkeep' ("leave this one alone" with them). Nothing else is touched. Pull requests, branches, reports
-- and release trains stay; an open pull request of a run is then a fix like any other.
-- 20261226100100 stays as it is: its functions filter on columns that this file does not touch.
-- To only stop upkeep, this file is not needed:
--   update public.project_settings set upkeep_enabled = false where upkeep_enabled;
-- =============================================================================
begin;
set local lock_timeout = '5s';

delete from public.work_claims where kind = 'upkeep';
delete from public.skill_runs where kind = 'upkeep';
delete from public.gate_runs where gate = 'upkeep';
update public.work_hosts set takes = array_remove(takes, 'upkeep') where 'upkeep' = any (takes);

alter table public.project_settings
  drop constraint if exists project_settings_upkeep_check,
  drop column if exists upkeep_enabled,
  drop column if exists upkeep_kinds,
  drop column if exists upkeep_run_on,
  drop column if exists upkeep_jobs_per_day,
  drop column if exists upkeep_stop_percent,
  drop column if exists upkeep_window;

alter table public.work_claims drop constraint if exists work_claims_kind_target;
alter table public.work_claims drop column if exists skill_run_round_id;
alter table public.work_claims
  add constraint work_claims_kind_target check (
    (kind = 'fix' and report_id is not null and merge_queue_id is null and ux_run_id is null)
    or (kind = 'conflict' and report_id is null and merge_queue_id is not null and ux_run_id is null)
    or (kind = 'audit' and report_id is null and merge_queue_id is null and ux_run_id is null)
    or (kind = 'fresh_eyes' and report_id is null and merge_queue_id is null and ux_run_id is not null)
    or (kind = 'capture' and report_id is null and merge_queue_id is null and ux_run_id is not null)
  );

do $$
declare
  v record;
  v_def  text;
begin
  for v in
    select * from (values
      ('public.gate_runs'::regclass,  'gate_runs_gate_check',   'gate = any (array[%s]::text[])'),
      ('public.work_hosts'::regclass, 'work_hosts_takes_check', 'takes <@ array[%s]::text[]')
    ) as t (tbl, con, expr)
  loop
    select pg_get_constraintdef(oid) into v_def from pg_constraint where conrelid = v.tbl and conname = v.con;
    if v_def is null then
      raise exception '% not found; refusing to guess the allowed values', v.con;
    end if;
    execute format('alter table %s drop constraint %I', v.tbl, v.con);
    execute format('alter table %s add constraint %I check (' || v.expr || ')', v.tbl, v.con,
      (select string_agg(quote_literal(x), ', ' order by x)
         from (select distinct m[1] as x from regexp_matches(v_def, '''([^'']+)''', 'g') as m) l
        where x <> 'upkeep'));
  end loop;
end $$;

drop index if exists public.idx_gate_findings_key;
alter table public.gate_findings drop constraint if exists gate_findings_finding_key_check, drop column if exists finding_key;

drop function if exists public.take_over_upkeep_job(uuid, uuid, text, uuid, integer);
drop function if exists public.seal_upkeep_run(uuid, uuid, text, uuid, text);
drop table if exists public.skill_run_rounds;
drop function if exists public.skill_run_rounds_need_open_run();

drop index if exists public.uq_skill_runs_one_upkeep, public.uq_skill_runs_id_project;
alter table public.skill_runs
  drop constraint if exists skill_runs_upkeep_check,
  drop constraint if exists skill_runs_upkeep_text_check,
  drop constraint if exists skill_runs_status_check,
  drop column if exists kind,
  drop column if exists run_on,
  drop column if exists base_sha,
  drop column if exists head_sha,
  drop column if exists branch,
  drop column if exists sealed_at,
  drop column if exists end_as,
  drop column if exists end_by;
alter table public.skill_runs add constraint skill_runs_status_check check (status in ('active', 'done', 'stopped'));

notify pgrst, 'reload schema';
commit;

-- Then take the row of this migration out of supabase_migrations.schema_migrations, so it can be applied again.
