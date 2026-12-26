-- =============================================================================
-- 20261227130000_ci_upkeep_looks
--
-- Upkeep looks at an app's CI by itself, once a day (ADR 0162). It reads and lists; it changes nothing.
--
--   project_settings.ci_upkeep_enabled   the switch, off
--   gate_runs / gate_findings            what one look found, on a gate of its own, 'ci_upkeep'
--   ci_jobs.from_fork                    whether the run came from a fork. Null: not known, as for every row from
--                                        before this migration. The collector writes it apart from the job itself.
--   ci_commit_trees                      which files a commit holds, as GitHub's hash of them: two commits with
--                                        the same hash hold the same files. Kept 30 days, like ci_jobs: the cron
--                                        function ci-jobs-collector deletes older rows (deleteExpiredCiRows).
--   ci_upkeep_answers                    "useful" or "not useful" about a find, and the switch back on of a rule
--                                        that had switched itself off. Outlives the list the find stood in.
--
-- Rights: the two new tables are for the server only. Members read and answer through the routes. All rows go with
-- the app.
--
-- ORDER: this migration first, the functions after it. Way back: the functions first, then
-- packages/server/supabase/scripts/20261227130000_ci_upkeep_looks.rollback.sql
-- Without it the collector stores its jobs as before and never looks; only the routes of this feature fail.
--
-- ADDITIVE and repeatable: no row is changed or deleted, and the two new columns rewrite no table. Needs 20261226100000 (gate_findings.finding_key).
--
-- Verify after apply:
--   select relname, relrowsecurity from pg_class where relname in ('ci_commit_trees', 'ci_upkeep_answers');  -- twice true
--   select count(*) from pg_policies where tablename in ('ci_commit_trees', 'ci_upkeep_answers') and policyname <> 'second_step_required' and roles <> '{service_role}';  -- 0
--   select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'ci_jobs' and column_name = 'from_fork';  -- 1
--   select count(*) from public.project_settings where ci_upkeep_enabled;                                   -- 0
-- =============================================================================
set local lock_timeout = '5s';

alter table public.project_settings add column if not exists ci_upkeep_enabled boolean not null default false;
comment on column public.project_settings.ci_upkeep_enabled is
  'Upkeep looks at the CI of this app once a day and lists what it finds (ADR 0162). It only reads.';

alter table public.ci_jobs add column if not exists from_fork boolean;
comment on column public.ci_jobs.from_fork is
  'GitHub said that the run came from a fork (head_repository is another repository). Null: not known. Upkeep counts only runs of this repository (ADR 0162).';

-- The allowed gates, read from the database and extended by one, never restated.
do $$
declare
  v_def  text;
  v_vals text[];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.gate_runs'::regclass and conname = 'gate_runs_gate_check';
  if v_def is null then
    raise exception 'gate_runs_gate_check not found; refusing to guess the allowed values';
  end if;
  select array_agg(distinct m[1]) into v_vals from regexp_matches(v_def, '''([^'']+)''', 'g') as m;
  if v_vals is null then
    raise exception 'could not read the values of gate_runs_gate_check: %', v_def;
  end if;
  if 'ci_upkeep' = any (v_vals) then return; end if;
  alter table public.gate_runs drop constraint gate_runs_gate_check;
  execute format('alter table public.gate_runs add constraint gate_runs_gate_check check (gate = any (array[%s]::text[])) not valid',
    (select string_agg(quote_literal(x), ', ' order by x) from unnest(v_vals || array['ci_upkeep']) as x));
  alter table public.gate_runs validate constraint gate_runs_gate_check;
end $$;

create table if not exists public.ci_commit_trees (
  project_id uuid not null references public.projects (id) on delete cascade,
  repo       text not null check (repo ~ '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' and char_length(repo) <= 200),
  sha        text not null check (sha ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  tree       text not null check (tree ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  created_at timestamptz not null default now(),
  primary key (project_id, repo, sha)
);
create index if not exists idx_ci_commit_trees_created on public.ci_commit_trees (created_at);
comment on table public.ci_commit_trees is
  'GitHub''s hash of the files of a commit (ADR 0162). Two commits with the same tree hold the same files. Kept 30 days. Written and read by the server.';

create table if not exists public.ci_upkeep_answers (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects (id) on delete cascade,
  -- With its version, as in tiny_job@1: a rule that was changed starts again.
  rule        text not null check (rule ~ '^[a-z][a-z0-9_]{0,59}@[0-9]{1,4}$'),
  finding_key text check (finding_key ~ '^[0-9a-f]{64}$'),
  answer      text not null check (answer in ('useful', 'not_useful', 'rule_on')),
  answered_by uuid references auth.users (id) on delete set null,
  answered_at timestamptz not null default now(),
  constraint ci_upkeep_answers_about check ((answer = 'rule_on') = (finding_key is null)),
  -- One answer per find; a second one replaces it. Rows of rule_on have no key and may repeat.
  constraint ci_upkeep_answers_once unique (project_id, rule, finding_key)
);
create index if not exists idx_ci_upkeep_answers_by on public.ci_upkeep_answers (answered_by) where answered_by is not null;
comment on table public.ci_upkeep_answers is
  'What a person said about a find of ci_upkeep (ADR 0162). More than 10 % "not useful" over at least 20 answers of an organization switches the rule off there; rule_on is a person switching it on again.';

alter table public.ci_commit_trees enable row level security;
alter table public.ci_upkeep_answers enable row level security;
revoke all on table public.ci_commit_trees from public, anon, authenticated;
revoke all on table public.ci_upkeep_answers from public, anon, authenticated;
grant select, insert, update, delete on table public.ci_commit_trees to service_role;
grant select, insert, update, delete on table public.ci_upkeep_answers to service_role;
select public.require_second_step('public.ci_commit_trees');
select public.require_second_step('public.ci_upkeep_answers');

drop policy if exists ci_commit_trees_service on public.ci_commit_trees;
create policy ci_commit_trees_service on public.ci_commit_trees for all to service_role using (true) with check (true);
drop policy if exists ci_upkeep_answers_service on public.ci_upkeep_answers;
create policy ci_upkeep_answers_service on public.ci_upkeep_answers for all to service_role using (true) with check (true);
