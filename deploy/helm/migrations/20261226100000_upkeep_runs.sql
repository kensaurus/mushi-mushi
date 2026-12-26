-- =============================================================================
-- 20261226100000_upkeep_runs
--
-- Upkeep (ADR 0161): small measured changes that keep the behaviour, one job at a time.
--
--   skill_runs         an upkeep run is a run of its own kind. It is open with status 'collecting', a value
--                      no older server asks for: every version before this one works only on runs with
--                      status 'active', so it cannot pick up, stop or count an upkeep run.
--   skill_run_rounds   one row per job: the item (places, names, sizes; never code), who holds it, its commit,
--                      what the server read in the commit and what a machine reported about it.
--   gate_runs / gate_findings   the list a tool made, on a gate of its own, 'upkeep'.
--   work_claims / work_hosts    a worker that says it takes upkeep jobs, and its claim on one.
--   project_settings   the switch (off) and the limits a person sets.
--
-- Two kinds of evidence, never one word for both:
--   accepted       the server read the commit itself (server_check). Merging still needs CI and approval.
--   machine_only   only a machine said so (machine_proof): the server cannot read this repository.
-- The CHECKs below hold that apart, whatever the code does.
--
-- Names, paths, reasons and proofs come from outside: every one has a length limit here.
--
-- Rights: like skill_runs. Members of the app read, after their second sign-in step; anon has nothing; only
-- the server writes. App keys never reach a table, they go through the routes.
--
-- ORDER: this migration first, the functions after it. Way back: the functions first, then
-- packages/server/supabase/scripts/20261226100000_upkeep_runs.rollback.sql
-- The functions read skill_runs.kind. Without that column the list of skill runs, their start, stop and cron
-- fail, and so does every upkeep route. The merge queue, release trains and "Decide for me" take the missing
-- column as "this database holds no upkeep" and go on as before; any other failed read makes them wait.
--
-- ADDITIVE and repeatable: no row is changed or deleted. Every new CHECK on an existing table is added NOT
-- VALID and then validated.
--
-- Verify after apply:
--   select relrowsecurity from pg_class where oid = 'public.skill_run_rounds'::regclass;                 -- true
--   select count(*) from pg_policies where tablename = 'skill_run_rounds';                               -- 3
--   select conname from pg_constraint where not convalidated and connamespace = 'public'::regnamespace;  -- none new
--   select count(*) from public.project_settings where upkeep_enabled;                                   -- 0
-- =============================================================================
set local lock_timeout = '5s';

-- ── skill_runs: a run that collects ─────────────────────────────────────────
alter table public.skill_runs
  add column if not exists kind      text not null default 'scope',
  add column if not exists run_on    text,
  add column if not exists base_sha  text,
  add column if not exists head_sha  text,
  add column if not exists branch    text,
  add column if not exists sealed_at timestamptz,
  add column if not exists end_as    text,
  add column if not exists end_by    uuid references auth.users (id) on delete set null;

alter table public.skill_runs drop constraint if exists skill_runs_status_check;
alter table public.skill_runs
  add constraint skill_runs_status_check check (status in ('active', 'done', 'stopped', 'collecting')) not valid;
alter table public.skill_runs validate constraint skill_runs_status_check;

alter table public.skill_runs drop constraint if exists skill_runs_upkeep_check;
alter table public.skill_runs
  add constraint skill_runs_upkeep_check check (
    (kind = 'scope' and status <> 'collecting' and run_on is null)
    -- 'is true' because a CHECK lets an unknown answer pass.
    or (kind = 'upkeep' and status <> 'active' and (run_on in ('own_agent', 'lane')) is true)
  ) not valid;
alter table public.skill_runs validate constraint skill_runs_upkeep_check;

alter table public.skill_runs drop constraint if exists skill_runs_upkeep_text_check;
alter table public.skill_runs
  add constraint skill_runs_upkeep_text_check check (
    (base_sha is null or base_sha ~ '^([0-9a-f]{40}|[0-9a-f]{64})$')
    and (head_sha is null or head_sha ~ '^([0-9a-f]{40}|[0-9a-f]{64})$')
    and (branch is null or char_length(branch) between 1 and 200)
    -- A run that takes jobs has no end yet.
    and (end_as is null or (end_as in ('pull_request', 'release', 'by_hand', 'drop') and sealed_at is not null))
  ) not valid;
alter table public.skill_runs validate constraint skill_runs_upkeep_text_check;

create unique index if not exists uq_skill_runs_one_upkeep
  on public.skill_runs (project_id) where kind = 'upkeep' and status = 'collecting';
-- For the pair below: a job cannot hang on the run of another app.
create unique index if not exists uq_skill_runs_id_project on public.skill_runs (id, project_id);

comment on column public.skill_runs.kind is
  'scope: a skill applied to a part of the app (ADR 0042). upkeep: a run that collects upkeep jobs (ADR 0161).';
comment on column public.skill_runs.sealed_at is
  'Upkeep: from here on the run takes no more jobs and its pull request comes next. Set only by seal_upkeep_run.';
comment on column public.skill_runs.end_as is
  'Upkeep: pull_request opens the run''s one pull request, release also puts it into the merge queue for end_by, the person who said so. by_hand and drop end the run without one.';

-- ── skill_run_rounds: one upkeep job ────────────────────────────────────────
create table if not exists public.skill_run_rounds (
  id             uuid primary key default gen_random_uuid(),
  skill_run_id   uuid not null,
  project_id     uuid not null references public.projects (id) on delete cascade,
  -- 1, 2, 3 … in its run: what a person types.
  job            integer not null check (job between 1 and 1000),

  item_kind      text not null check (item_kind in ('unused', 'copied', 'large_file', 'backlog')),
  -- { names, files, size, line, hash }: places and names, never code.
  item           jsonb not null check (jsonb_typeof(item) = 'object' and char_length(item::text) <= 16000),
  -- sha256 of the item's key; the same in the next list, whatever line it moved to.
  finding_key    text not null check (finding_key ~ '^[0-9a-f]{64}$'),

  state          text not null default 'held'
                 check (state in ('held', 'awaiting_proof', 'accepted', 'machine_only', 'refused', 'nothing_to_do', 'given_back')),
  -- A code from the program, and a sentence that may quote an agent or a tool.
  reason         text check (reason ~ '^[a-z][a-z0-9_]{0,59}$'),
  detail         text check (char_length(detail) <= 1000),

  -- New at every hold: whoever held the job before has an old one, also when it is the same person. It is what
  -- the holder proves itself with, so nobody but the server can read it (see the grant below).
  hold_id        uuid,
  held_by        text check (held_by in ('key', 'worker')),
  held_by_key    uuid references public.project_api_keys (id) on delete set null,
  held_until     timestamptz,
  holds          integer not null default 1 check (holds between 1 and 2),

  start_sha      text not null check (start_sha ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  commit_sha     text check (commit_sha ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  branch         text check (char_length(branch) between 1 and 200),

  -- What the server read in the commit: lines, files, removed assertions, problems.
  server_check   jsonb check (jsonb_typeof(server_check) = 'object' and char_length(server_check::text) <= 16000),
  -- What a machine reported about the same commit: the tool's numbers, type check, tests.
  machine_proof  jsonb check (jsonb_typeof(machine_proof) = 'object' and char_length(machine_proof::text) <= 16000),
  proof_by_key   uuid references public.project_api_keys (id) on delete set null,
  proof_at       timestamptz,

  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  finished_at    timestamptz,

  constraint skill_run_rounds_run foreign key (skill_run_id, project_id) references public.skill_runs (id, project_id) on delete cascade,
  constraint skill_run_rounds_job_once unique (skill_run_id, job),
  constraint skill_run_rounds_holder check (held_by = 'key' or held_by_key is null),
  constraint skill_run_rounds_open check (
    case when state in ('held', 'awaiting_proof')
      then hold_id is not null and held_by is not null and held_until is not null and finished_at is null
      else held_until is null and finished_at is not null
    end
  ),
  constraint skill_run_rounds_commit check (
    case state
      when 'held' then commit_sha is null and server_check is null and machine_proof is null
      when 'awaiting_proof' then commit_sha is not null and machine_proof is null
      when 'accepted' then commit_sha is not null and server_check is not null and machine_proof is not null
      when 'machine_only' then commit_sha is not null and server_check is null and machine_proof is not null
      else true
    end
  )
);

create unique index if not exists uq_skill_run_rounds_one_open
  on public.skill_run_rounds (skill_run_id) where state in ('held', 'awaiting_proof');
-- "Tried in the last 30 days", for every item of an app at once.
create index if not exists idx_skill_run_rounds_tried on public.skill_run_rounds (project_id, created_at desc);
create index if not exists idx_skill_run_rounds_held_by_key on public.skill_run_rounds (held_by_key) where held_by_key is not null;
create index if not exists idx_skill_run_rounds_proof_by_key on public.skill_run_rounds (proof_by_key) where proof_by_key is not null;

comment on table public.skill_run_rounds is
  'One upkeep job (ADR 0161): the item, who holds it, its commit, and what was read or reported about it. Holds no code. Members read, the server writes.';
comment on column public.skill_run_rounds.state is
  'accepted: the server read the commit itself. machine_only: only a machine reported it, shown as "checked on your machine". Neither replaces CI or an approval.';
comment on column public.skill_run_rounds.machine_proof is
  'Reported by a machine that holds a key of the app. It is what somebody told us, never what the server saw.';

alter table public.skill_run_rounds enable row level security;
select public.require_second_step('public.skill_run_rounds');

drop policy if exists skill_run_rounds_member_select on public.skill_run_rounds;
create policy skill_run_rounds_member_select on public.skill_run_rounds
  for select to authenticated using ((select private.is_project_member(project_id)));
drop policy if exists skill_run_rounds_service_write on public.skill_run_rounds;
create policy skill_run_rounds_service_write on public.skill_run_rounds
  for all to service_role using (true) with check (true);

revoke all on table public.skill_run_rounds from public, anon, authenticated;
-- Every column but hold_id.
grant select (
  id, skill_run_id, project_id, job, item_kind, item, finding_key, state, reason, detail, held_by, held_by_key,
  held_until, holds, start_sha, commit_sha, branch, server_check, machine_proof, proof_by_key, proof_at,
  created_at, updated_at, finished_at
) on table public.skill_run_rounds to authenticated;
grant select, insert, update, delete on table public.skill_run_rounds to service_role;

-- A new job needs a run that still takes jobs. The lock makes it wait for a run that is being closed right now.
create or replace function public.skill_run_rounds_need_open_run()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1
     from public.skill_runs r
    where r.id = new.skill_run_id
      and r.kind = 'upkeep'
      and r.status = 'collecting'
      and r.sealed_at is null
      for share;
  if not found then
    raise exception 'This upkeep run takes no more jobs.'
      using errcode = 'check_violation', constraint = 'skill_run_rounds_need_open_run';
  end if;
  return new;
end;
$$;
revoke all on function public.skill_run_rounds_need_open_run() from public, anon, authenticated;

drop trigger if exists skill_run_rounds_need_open_run on public.skill_run_rounds;
create trigger skill_run_rounds_need_open_run
  before insert on public.skill_run_rounds
  for each row execute function public.skill_run_rounds_need_open_run();

-- ── The list: gate 'upkeep', and a key that survives the next list ──────────
alter table public.gate_findings add column if not exists finding_key text;
alter table public.gate_findings drop constraint if exists gate_findings_finding_key_check;
alter table public.gate_findings
  add constraint gate_findings_finding_key_check check (
    -- Rows of the other gates have no key and stay as they are. An upkeep row comes from a tool on somebody's
    -- machine, so everything in it has a limit. It is work somebody may do, never a problem: always 'info', which
    -- also keeps it out of portfolio_repeated_findings.
    finding_key is null
    or (
      finding_key ~ '^[0-9a-f]{64}$'
      and severity = 'info'
      and char_length(message) <= 500
      and char_length(coalesce(rule_id, '')) <= 100
      and char_length(coalesce(file_path, '')) <= 500
      and char_length(coalesce(suggested_fix::text, '')) <= 16000
      and char_length(coalesce(allowlist_reason, '')) <= 500
    )
  ) not valid;
alter table public.gate_findings validate constraint gate_findings_finding_key_check;
create index if not exists idx_gate_findings_key on public.gate_findings (project_id, finding_key) where finding_key is not null;
comment on column public.gate_findings.finding_key is
  'Upkeep (ADR 0161): sha256 of the item''s kind, places and names, without its line, so "leave this one alone" still counts in the next list.';

-- Two lists of allowed words, each read from the database and extended by one, never restated.
do $$
declare
  v record;
  v_def  text;
  v_vals text[];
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
    select array_agg(distinct m[1]) into v_vals from regexp_matches(v_def, '''([^'']+)''', 'g') as m;
    if v_vals is null then
      raise exception 'could not read the values of %: %', v.con, v_def;
    end if;
    continue when 'upkeep' = any (v_vals);
    execute format('alter table %s drop constraint %I', v.tbl, v.con);
    execute format('alter table %s add constraint %I check (' || v.expr || ') not valid', v.tbl, v.con,
      (select string_agg(quote_literal(x), ', ' order by x) from unnest(v_vals || array['upkeep']) as x));
    execute format('alter table %s validate constraint %I', v.tbl, v.con);
  end loop;
end $$;

-- ── A worker's claim on an upkeep job ───────────────────────────────────────
alter table public.work_claims
  add column if not exists skill_run_round_id uuid references public.skill_run_rounds (id) on delete cascade;

alter table public.work_claims drop constraint if exists work_claims_kind_target;
alter table public.work_claims
  add constraint work_claims_kind_target check (
    (kind = 'fix' and report_id is not null and merge_queue_id is null and ux_run_id is null and skill_run_round_id is null)
    or (kind = 'conflict' and report_id is null and merge_queue_id is not null and ux_run_id is null and skill_run_round_id is null)
    or (kind = 'audit' and report_id is null and merge_queue_id is null and ux_run_id is null and skill_run_round_id is null)
    or (kind = 'fresh_eyes' and report_id is null and merge_queue_id is null and ux_run_id is not null and skill_run_round_id is null)
    or (kind = 'capture' and report_id is null and merge_queue_id is null and ux_run_id is not null and skill_run_round_id is null)
    or (kind = 'upkeep' and report_id is null and merge_queue_id is null and ux_run_id is null and skill_run_round_id is not null)
  ) not valid;
alter table public.work_claims validate constraint work_claims_kind_target;

create unique index if not exists uq_work_claims_active_upkeep_job
  on public.work_claims (skill_run_round_id) where status = 'active' and skill_run_round_id is not null;
create index if not exists idx_work_claims_upkeep_job
  on public.work_claims (skill_run_round_id) where skill_run_round_id is not null;

-- A job whose time ran out: the next one who asks takes it over in this one statement, with the database's
-- clock. The first time it is held again, from the start. The second time it goes back for 30 days and still
-- says who held it last. A worker that held it loses its claim here too, so the next worker can claim the job.
-- No row: nothing had run out, or the run takes no more jobs.
create or replace function public.take_over_upkeep_job(
  p_project uuid,
  p_run uuid,
  p_held_by text,
  p_key uuid,
  p_minutes integer
) returns setof public.skill_run_rounds
language sql
security invoker
set search_path = ''
as $$
  with late as (
    select j.id, j.holds < 2 as again
      from public.skill_runs r
      join public.skill_run_rounds j on j.skill_run_id = r.id
     where j.project_id = p_project
       and j.skill_run_id = p_run
       and j.state in ('held', 'awaiting_proof')
       and j.held_until <= now()
       and r.kind = 'upkeep'
       and r.status = 'collecting'
       and r.sealed_at is null
       for update of r, j
  ), ended as (
    update public.work_claims c
       set status       = 'expired',
           outcome      = 'lease_expired',
           failure_kind = 'infra',
           detail       = 'The time for this upkeep job ran out.',
           finished_at  = now(),
           updated_at   = now()
      from late
     where c.skill_run_round_id = late.id
       and c.status = 'active'
  )
  update public.skill_run_rounds j
     set state         = case when late.again then 'held' else 'given_back' end,
         reason        = case when late.again then null else 'time_ran_out' end,
         detail        = null,
         holds         = 2,
         hold_id       = gen_random_uuid(),
         held_by       = case when late.again then p_held_by else j.held_by end,
         held_by_key   = case when late.again then p_key else j.held_by_key end,
         held_until    = case when late.again then now() + make_interval(mins => least(greatest(p_minutes, 1), 1440)) end,
         commit_sha    = case when late.again then null else j.commit_sha end,
         branch        = case when late.again then null else j.branch end,
         server_check  = case when late.again then null else j.server_check end,
         finished_at   = case when late.again then null else now() end,
         updated_at    = now()
    from late
   where j.id = late.id
  returning j.*
$$;

comment on function public.take_over_upkeep_job(uuid, uuid, text, uuid, integer) is
  'ADR 0161: give an upkeep job whose time ran out to the one who asks now. A new hold_id shuts the first holder out.';
revoke all on function public.take_over_upkeep_job(uuid, uuid, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.take_over_upkeep_job(uuid, uuid, text, uuid, integer) to service_role;

-- Close a run for new jobs. Refused while somebody works on a job; a job whose time ran out is given back here,
-- and its worker loses the claim, so nothing is left open behind a closed run. How it ends is written
-- in the same step: by_hand and drop end the run here, so no pull request can follow them.
-- Answers: 'sealed', 'job_open' (nothing changed) or 'not_open' (no such run, or closed already).
create or replace function public.seal_upkeep_run(p_project uuid, p_run uuid, p_end_as text, p_end_by uuid, p_note text default null)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Locked first: a job handed out at the same moment is then seen by the next line.
  perform 1
     from public.skill_runs r
    where r.id = p_run and r.project_id = p_project
      and r.kind = 'upkeep' and r.status = 'collecting' and r.sealed_at is null
      for update;
  if not found then
    return 'not_open';
  end if;

  if exists (
    select 1 from public.skill_run_rounds j
     where j.skill_run_id = p_run and j.state in ('held', 'awaiting_proof') and j.held_until > now()
  ) then
    return 'job_open';
  end if;

  with late as (
    update public.skill_run_rounds j
       set state = 'given_back', reason = 'time_ran_out', detail = null, held_until = null,
           finished_at = now(), updated_at = now()
     where j.skill_run_id = p_run and j.state in ('held', 'awaiting_proof')
    returning j.id
  )
  update public.work_claims c
     set status = 'expired', outcome = 'lease_expired', failure_kind = 'infra',
         detail = 'The time for this upkeep job ran out.', finished_at = now(), updated_at = now()
    from late
   where c.skill_run_round_id = late.id and c.status = 'active';

  update public.skill_runs
     set sealed_at = now(), end_as = p_end_as, end_by = p_end_by, stop_reason = p_note, updated_at = now(),
         status = case p_end_as when 'by_hand' then 'done' when 'drop' then 'stopped' else status end
   where id = p_run;
  return 'sealed';
end;
$$;

comment on function public.seal_upkeep_run(uuid, uuid, text, uuid, text) is
  'ADR 0161: from here on the run takes no more jobs. Refused while a job is held and its time has not run out.';
revoke all on function public.seal_upkeep_run(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.seal_upkeep_run(uuid, uuid, text, uuid, text) to service_role;

-- ── The switch and the limits, for a person in the console ──────────────────
alter table public.project_settings
  add column if not exists upkeep_enabled      boolean not null default false,
  -- The kinds a person can choose. Large files and backlog rows are never given out yet (ADR 0161).
  add column if not exists upkeep_kinds        text[]  not null default array['unused', 'copied'],
  add column if not exists upkeep_run_on       text    not null default 'own_agent',
  add column if not exists upkeep_jobs_per_day integer not null default 3,
  add column if not exists upkeep_stop_percent integer not null default 80,
  add column if not exists upkeep_window       text    not null default 'last_48h';

alter table public.project_settings drop constraint if exists project_settings_upkeep_check;
alter table public.project_settings
  add constraint project_settings_upkeep_check check (
    upkeep_kinds <@ array['unused', 'copied', 'large_file', 'backlog']::text[]
    and cardinality(upkeep_kinds) between 1 and 4
    and upkeep_run_on in ('own_agent', 'lane')
    and upkeep_jobs_per_day between 1 and 50
    and upkeep_stop_percent between 10 and 95
    and upkeep_window in ('last_48h', 'any_time')
  ) not valid;
alter table public.project_settings validate constraint project_settings_upkeep_check;

comment on column public.project_settings.upkeep_enabled is
  'Upkeep jobs for this app (ADR 0161). Off by default; only a console session turns it on.';

notify pgrst, 'reload schema';
