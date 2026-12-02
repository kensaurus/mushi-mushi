-- =============================================================================
-- 20261202210000_prompt_governance.sql — ADR 0089: prompt versions are
-- immutable, traffic and activation need a named owner/admin approval backed
-- by a golden-set result, and every rollout writes an audit row.
--
-- What this enforces in the database (not only in the API routes):
--   1. Content of a prompt version never changes. `content_hash` is computed
--      here; an edit is a new row.
--   2. A version gets traffic or becomes active only through
--      approve_prompt_rollout(), which checks the actor's role, the golden-set
--      result for this exact content, and writes audit_logs. A direct UPDATE
--      from the API roles that raises traffic or activates is refused.
--   3. New rows start at 0% and inactive. Lowering traffic, pausing,
--      deactivating and archiving stay open (they only reduce exposure).
--   4. At most one live candidate per scope and stage, so selection is never
--      decided by row order.
--   5. The judge stage takes no traffic split, and the judge's own score is
--      never recorded against a judge prompt.
--   6. promote_prompt_candidate() (automatic promotion) is retired.
--
-- Sessions that are not the PostgREST `authenticator` (migrations, the SQL
-- editor, pg_cron) are the owner's own and stay trusted for traffic changes.
-- Content immutability applies to everyone.
--
-- Production rows that change here: the derived content_hash backfill, and
-- the global stage2 candidate v3-visual-layout, demoted to a 0% draft (see
-- below). Other candidates that already have traffic but no approval stop
-- being served by getPromptForStage (read-time gate), without touching their
-- rows.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Content hash, archive and approval columns
-- ---------------------------------------------------------------------------

create or replace function public.prompt_version_content_hash(p_template text, p_rubric jsonb)
returns text
language sql
immutable
set search_path = ''
as $fn$
  select encode(
    sha256(convert_to(coalesce(p_template, '') || E'\n--judge-rubric--\n' || coalesce(p_rubric::text, ''), 'UTF8')),
    'hex'
  )
$fn$;

alter table public.prompt_versions
  add column if not exists content_hash text,
  add column if not exists archived_at timestamptz,
  add column if not exists rollout_approved_at timestamptz,
  add column if not exists rollout_approved_by uuid,
  add column if not exists rollout_approved_eval_run_id uuid;

update public.prompt_versions
   set content_hash = public.prompt_version_content_hash(prompt_template, judge_rubric)
 where content_hash is null;

alter table public.prompt_versions alter column content_hash set not null;

-- The global stage2 candidate v3-visual-layout was set to a 50% split without
-- a golden-set eval or a named approver. It is demoted to a 0% draft here, so
-- the database matches what is served: the row and its history stay, and
-- nothing is deleted. It can serve again only through the new path: a
-- golden-set eval keyed by its content hash, then approve_prompt_rollout(),
-- which writes the audit row. Runs before the guard trigger exists; lowering
-- traffic is always allowed anyway.
update public.prompt_versions
   set traffic_percentage = 0, rollout_canary_pct = 0
 where project_id is null
   and stage = 'stage2'
   and version = 'v3-visual-layout'
   and is_candidate
   and not coalesce(is_active, false)
   and rollout_approved_at is null
   and (traffic_percentage > 0 or rollout_canary_pct > 0);

comment on column public.prompt_versions.content_hash is
  'sha256 of prompt_template + judge_rubric. Set by trigger; the row content never changes (ADR 0089).';
comment on column public.prompt_versions.rollout_approved_at is
  'When an owner/admin approved traffic or activation for this exact content (approve_prompt_rollout). getPromptForStage serves a candidate only when this is set.';

-- One live candidate per scope + stage (traffic or canary above 0).
create unique index if not exists uq_prompt_versions_one_live_candidate
  on public.prompt_versions (coalesce(project_id::text, 'global'), stage)
  where is_candidate and (traffic_percentage > 0 or rollout_canary_pct > 0);

-- The judge is never A/B split: its candidates would be graded by nobody.
alter table public.prompt_versions
  drop constraint if exists prompt_versions_judge_no_split;
alter table public.prompt_versions
  add constraint prompt_versions_judge_no_split
  check (stage <> 'judge' or coalesce(is_active, false) or (coalesce(traffic_percentage, 0) = 0 and rollout_canary_pct = 0));

-- ---------------------------------------------------------------------------
-- 2. Golden-set eval runs (immutable evidence)
-- ---------------------------------------------------------------------------

create table if not exists public.prompt_eval_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade,
  prompt_version_id uuid references public.prompt_versions(id) on delete set null,
  stage text not null check (stage in ('stage1', 'stage2', 'judge')),
  version text not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  model text not null,
  dataset_id text not null,
  dataset_sha256 text not null check (dataset_sha256 ~ '^[0-9a-f]{64}$'),
  case_count integer not null check (case_count > 0),
  passed_count integer not null check (passed_count >= 0 and passed_count <= case_count),
  score double precision not null check (score >= 0 and score <= 1),
  min_score double precision not null check (min_score >= 0 and min_score <= 1),
  baseline_version_id uuid,
  baseline_version text,
  baseline_content_hash text,
  baseline_score double precision check (baseline_score is null or (baseline_score >= 0 and baseline_score <= 1)),
  passed boolean not null,
  results jsonb not null default '[]'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  -- `passed` cannot disagree with the numbers it summarises.
  constraint prompt_eval_runs_passed_consistent
    check (passed = (score >= min_score and (baseline_score is null or score >= baseline_score)))
);

create index if not exists idx_prompt_eval_runs_version
  on public.prompt_eval_runs (prompt_version_id, created_at desc);
create index if not exists idx_prompt_eval_runs_project
  on public.prompt_eval_runs (project_id, stage, created_at desc);

alter table public.prompt_eval_runs enable row level security;
revoke all on public.prompt_eval_runs from public, anon, authenticated;
grant select, insert on public.prompt_eval_runs to service_role;

alter table public.prompt_versions
  drop constraint if exists prompt_versions_rollout_eval_run_fkey;
alter table public.prompt_versions
  add constraint prompt_versions_rollout_eval_run_fkey
  foreign key (rollout_approved_eval_run_id) references public.prompt_eval_runs(id) on delete set null;

create or replace function public.prompt_eval_runs_immutable()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  -- Cascades (project deleted, version deleted) arrive from an RI trigger.
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  raise exception using
    errcode = '42501',
    message = 'Golden-set results are a permanent record and cannot be changed or deleted.';
end;
$fn$;

drop trigger if exists trg_prompt_eval_runs_immutable on public.prompt_eval_runs;
create trigger trg_prompt_eval_runs_immutable
  before update or delete on public.prompt_eval_runs
  for each row execute function public.prompt_eval_runs_immutable();

-- ---------------------------------------------------------------------------
-- 3. "Ready to promote" proposals (the old automatic promotion, now a proposal)
-- ---------------------------------------------------------------------------

create table if not exists public.prompt_promotion_proposals (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  stage text not null check (stage in ('stage1', 'stage2')),
  candidate_version_id uuid not null references public.prompt_versions(id) on delete cascade,
  candidate_content_hash text not null,
  active_version_id uuid references public.prompt_versions(id) on delete set null,
  candidate_score double precision not null,
  active_score double precision,
  candidate_evals integer not null,
  lift_pct double precision,
  reason text not null,
  status text not null default 'open' check (status in ('open', 'approved', 'dismissed', 'superseded')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists uq_prompt_promotion_proposals_open
  on public.prompt_promotion_proposals (candidate_version_id)
  where status = 'open';
create index if not exists idx_prompt_promotion_proposals_project
  on public.prompt_promotion_proposals (project_id, status, created_at desc);

alter table public.prompt_promotion_proposals enable row level security;
revoke all on public.prompt_promotion_proposals from public, anon, authenticated;
grant select, insert, update on public.prompt_promotion_proposals to service_role;

-- ---------------------------------------------------------------------------
-- 4. Guard trigger on prompt_versions
-- ---------------------------------------------------------------------------

create or replace function public.prompt_versions_guard()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_trusted boolean := session_user <> 'authenticator';
  v_approved boolean;
  v_raises boolean;
begin
  if tg_op = 'INSERT' then
    new.content_hash := public.prompt_version_content_hash(new.prompt_template, new.judge_rubric);
    if not v_trusted then
      if coalesce(new.is_active, false)
         or coalesce(new.traffic_percentage, 0) > 0
         or coalesce(new.rollout_canary_pct, 0) > 0 then
        raise exception using
          errcode = '42501',
          message = 'A new prompt version starts with no traffic. Run its golden-set check, then ask an owner or admin to approve it.';
      end if;
      new.archived_at := null;
      new.rollout_approved_at := null;
      new.rollout_approved_by := null;
      new.rollout_approved_eval_run_id := null;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if not v_trusted and pg_trigger_depth() <= 1 and (
         coalesce(old.is_active, false)
         or coalesce(old.total_evaluations, 0) > 0
         or old.rollout_approved_at is not null
         or exists (select 1 from public.prompt_eval_runs r where r.prompt_version_id = old.id)
       ) then
      raise exception using
        errcode = '42501',
        message = 'This prompt version has results or served traffic. Archive it instead of deleting it.';
    end if;
    return old;
  end if;

  -- UPDATE: content is immutable for everyone. parent_version_id may only go
  -- to NULL (its FK is ON DELETE SET NULL).
  if new.prompt_template is distinct from old.prompt_template
     or new.judge_rubric is distinct from old.judge_rubric
     or new.stage is distinct from old.stage
     or new.project_id is distinct from old.project_id
     or new.version is distinct from old.version
     or new.auto_generated is distinct from old.auto_generated
     or new.auto_generation_metadata is distinct from old.auto_generation_metadata
     or new.created_at is distinct from old.created_at
     or (new.parent_version_id is distinct from old.parent_version_id and new.parent_version_id is not null) then
    raise exception using
      errcode = '42501',
      message = 'Prompt versions cannot be edited. Save your change as a new version.';
  end if;
  new.content_hash := old.content_hash;

  if v_trusted then
    return new;
  end if;

  v_approved := coalesce(current_setting('mushi.prompt_rollout_approval', true), '') = new.id::text;

  if (new.rollout_approved_at is distinct from old.rollout_approved_at
      or new.rollout_approved_by is distinct from old.rollout_approved_by
      or new.rollout_approved_eval_run_id is distinct from old.rollout_approved_eval_run_id)
     and not v_approved then
    raise exception using
      errcode = '42501',
      message = 'Rollout approvals are recorded only by approve_prompt_rollout.';
  end if;

  v_raises :=
       (coalesce(new.is_active, false) and not coalesce(old.is_active, false))
    or coalesce(new.traffic_percentage, 0) > coalesce(old.traffic_percentage, 0)
    or coalesce(new.rollout_canary_pct, 0) > coalesce(old.rollout_canary_pct, 0)
    or (coalesce(old.rollout_paused, false) and not coalesce(new.rollout_paused, false)
        and (coalesce(new.traffic_percentage, 0) > 0 or coalesce(new.rollout_canary_pct, 0) > 0))
    or (coalesce(new.is_candidate, false) and not coalesce(old.is_candidate, false)
        and (coalesce(new.traffic_percentage, 0) > 0 or coalesce(new.rollout_canary_pct, 0) > 0))
    or (old.archived_at is not null and new.archived_at is null);

  if v_raises and not v_approved then
    raise exception using
      errcode = '42501',
      message = 'Giving a prompt traffic or making it active needs an owner or admin approval with a golden-set check.';
  end if;

  return new;
end;
$fn$;

drop trigger if exists trg_prompt_versions_guard on public.prompt_versions;
create trigger trg_prompt_versions_guard
  before insert or update or delete on public.prompt_versions
  for each row execute function public.prompt_versions_guard();

-- The API roles never write prompt_versions directly (RLS has no write
-- policy); the stray grants go.
revoke insert, update, delete, truncate, references, trigger on public.prompt_versions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Who may approve (same precedence as the API's manageableProjectIds:
--    direct owner, then org role, then per-project role)
-- ---------------------------------------------------------------------------

create or replace function public.prompt_actor_role(p_project_id uuid, p_actor uuid)
returns text
language sql
stable
security definer
set search_path = public
as $fn$
  select case
    when exists (select 1 from projects p where p.id = p_project_id and p.owner_id = p_actor) then 'owner'
    else coalesce(
      (select om.role
         from projects p
         join organization_members om on om.organization_id = p.organization_id and om.user_id = p_actor
        where p.id = p_project_id
        limit 1),
      (select pm.role from project_members pm where pm.project_id = p_project_id and pm.user_id = p_actor limit 1)
    )
  end
$fn$;

revoke execute on function public.prompt_actor_role(uuid, uuid) from public, anon, authenticated;
grant execute on function public.prompt_actor_role(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 6. The one path to traffic or activation
-- ---------------------------------------------------------------------------

create or replace function public.approve_prompt_rollout(
  p_prompt_version_id uuid,
  p_actor_id uuid,
  p_action text,
  p_traffic_pct integer default null,
  p_eval_run_id uuid default null,
  p_override_reason text default null,
  p_proposal_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_pv prompt_versions%rowtype;
  v_active prompt_versions%rowtype;
  v_run prompt_eval_runs%rowtype;
  v_role text;
  v_reason text := nullif(btrim(coalesce(p_override_reason, '')), '');
  v_override boolean := false;
  v_from_traffic integer;
  v_to_traffic integer;
  v_action text;
begin
  if p_action is null or p_action not in ('traffic', 'activate') then
    raise exception using errcode = '22023', message = 'action must be traffic or activate';
  end if;
  if p_actor_id is null then
    raise exception using errcode = '42501', message = 'A named person must approve a prompt rollout.';
  end if;

  select * into v_pv from prompt_versions where id = p_prompt_version_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Prompt version not found.';
  end if;
  if v_pv.project_id is null then
    raise exception using errcode = '42501', message = 'Global default prompts change only through a reviewed release.';
  end if;
  if v_pv.archived_at is not null then
    raise exception using errcode = '22023', message = 'This prompt version is archived.';
  end if;

  perform pg_advisory_xact_lock(hashtext('prompt_rollout'), hashtext(v_pv.project_id::text || ':' || v_pv.stage));

  v_role := prompt_actor_role(v_pv.project_id, p_actor_id);
  if v_role is null or v_role not in ('owner', 'admin') then
    raise exception using errcode = '42501', message = 'Only project owners and admins can approve a prompt rollout.';
  end if;

  if v_pv.is_active then
    raise exception using errcode = '22023', message = 'This version is already active.';
  end if;

  if p_action = 'traffic' then
    if v_pv.stage = 'judge' then
      raise exception using errcode = '22023',
        message = 'Judge prompts take no traffic split. Activate one after it passes the judge golden set.';
    end if;
    if p_traffic_pct is null or p_traffic_pct < 1 or p_traffic_pct > 100 then
      raise exception using errcode = '22023', message = 'Traffic must be between 1 and 100 percent.';
    end if;
  end if;

  -- The version it is measured against: the project's active row, else the global one.
  select * into v_active from prompt_versions
   where project_id = v_pv.project_id and stage = v_pv.stage and is_active
   limit 1;
  if not found then
    select * into v_active from prompt_versions
     where project_id is null and stage = v_pv.stage and is_active
     limit 1;
  end if;

  if p_eval_run_id is not null then
    select * into v_run from prompt_eval_runs where id = p_eval_run_id;
    if not found
       or v_run.prompt_version_id is distinct from v_pv.id
       or v_run.content_hash <> v_pv.content_hash
       or v_run.stage <> v_pv.stage
       or (v_run.project_id is not null and v_run.project_id <> v_pv.project_id) then
      raise exception using errcode = '22023', message = 'That golden-set result is for a different prompt version.';
    end if;
    if v_run.created_at < now() - interval '30 days' then
      raise exception using errcode = '22023', message = 'That golden-set result is older than 30 days. Run the check again.';
    end if;
    if v_active.id is not null
       and (v_run.baseline_version_id is distinct from v_active.id
            or v_run.baseline_content_hash is distinct from v_active.content_hash) then
      raise exception using errcode = '22023', message = 'The active prompt changed since this check. Run the check again.';
    end if;
  end if;

  if p_eval_run_id is null or not v_run.passed then
    if v_reason is null or length(v_reason) < 10 then
      raise exception using errcode = '42501',
        message = 'This version has no passing golden-set result. Run the check, or an owner can approve with a written reason.';
    end if;
    if v_role <> 'owner' then
      raise exception using errcode = '42501',
        message = 'Only an owner can approve a version without a passing golden-set result.';
    end if;
    v_override := true;
  end if;

  perform set_config('mushi.prompt_rollout_approval', v_pv.id::text, true);
  v_from_traffic := coalesce(v_pv.traffic_percentage, 0);

  if p_action = 'traffic' then
    -- One live candidate per scope: any other steps back to 0 (a reduction).
    update prompt_versions
       set traffic_percentage = 0, rollout_canary_pct = 0
     where project_id = v_pv.project_id and stage = v_pv.stage and is_candidate and id <> v_pv.id
       and (traffic_percentage > 0 or rollout_canary_pct > 0);
    update prompt_versions
       set traffic_percentage = p_traffic_pct,
           rollout_canary_pct = 0,
           rollout_paused = false,
           is_candidate = true,
           rollout_approved_at = now(),
           rollout_approved_by = p_actor_id,
           rollout_approved_eval_run_id = p_eval_run_id
     where id = v_pv.id;
    v_to_traffic := p_traffic_pct;
    v_action := 'prompt.traffic_approved';
  else
    update prompt_versions
       set is_active = false, traffic_percentage = 0, rollout_canary_pct = 0
     where project_id = v_pv.project_id and stage = v_pv.stage and is_active and id <> v_pv.id;
    -- Live candidates were measured against the old baseline.
    update prompt_versions
       set traffic_percentage = 0, rollout_canary_pct = 0
     where project_id = v_pv.project_id and stage = v_pv.stage and is_candidate and id <> v_pv.id
       and (traffic_percentage > 0 or rollout_canary_pct > 0);
    update prompt_versions
       set is_active = true,
           is_candidate = false,
           traffic_percentage = 100,
           rollout_canary_pct = 0,
           rollout_paused = false,
           rollout_approved_at = now(),
           rollout_approved_by = p_actor_id,
           rollout_approved_eval_run_id = p_eval_run_id
     where id = v_pv.id;
    v_to_traffic := 100;
    v_action := 'prompt.promoted';
    update prompt_promotion_proposals
       set status = 'superseded', decided_by = p_actor_id, decided_at = now(), updated_at = now()
     where project_id = v_pv.project_id and stage = v_pv.stage and status = 'open'
       and candidate_version_id <> v_pv.id;
  end if;

  if p_proposal_id is not null then
    update prompt_promotion_proposals
       set status = 'approved', decided_by = p_actor_id, decided_at = now(), updated_at = now()
     where id = p_proposal_id and candidate_version_id = v_pv.id and status = 'open';
  end if;

  insert into audit_logs (project_id, actor_id, actor_type, action, resource_type, resource_id, metadata)
  values (
    v_pv.project_id, p_actor_id, 'user', v_action, 'prompt_version', v_pv.id::text,
    jsonb_build_object(
      'stage', v_pv.stage,
      'actor_role', v_role,
      'to_version', v_pv.version,
      'to_version_id', v_pv.id,
      'to_content_hash', v_pv.content_hash,
      'to_auto_generated', v_pv.auto_generated,
      'from_version', v_active.version,
      'from_version_id', v_active.id,
      'from_content_hash', v_active.content_hash,
      'traffic_from', v_from_traffic,
      'traffic_to', v_to_traffic,
      'eval_run_id', p_eval_run_id,
      'eval_score', v_run.score,
      'eval_baseline_score', v_run.baseline_score,
      'eval_passed', v_run.passed,
      'eval_model', v_run.model,
      'eval_dataset_id', v_run.dataset_id,
      'eval_dataset_sha256', v_run.dataset_sha256,
      'override', v_override,
      'override_reason', v_reason,
      'proposal_id', p_proposal_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'action', v_action,
    'versionId', v_pv.id,
    'trafficTo', v_to_traffic,
    'override', v_override
  );
end;
$fn$;

revoke execute on function public.approve_prompt_rollout(uuid, uuid, text, integer, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.approve_prompt_rollout(uuid, uuid, text, integer, uuid, text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 7. Automatic promotion is retired
-- ---------------------------------------------------------------------------

create or replace function public.promote_prompt_candidate(p_project_id uuid, p_stage text, p_candidate_version text)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
begin
  raise exception using
    errcode = '42501',
    message = 'Automatic prompt promotion is retired (ADR 0089). Use approve_prompt_rollout with a named approver.';
end;
$fn$;

revoke execute on function public.promote_prompt_candidate(uuid, text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. Score attribution by immutable row; the judge never scores its own stage
-- ---------------------------------------------------------------------------

alter table public.reports
  add column if not exists stage1_prompt_version_id uuid,
  add column if not exists stage2_prompt_version_id uuid;

comment on column public.reports.stage1_prompt_version_id is
  'prompt_versions.id that classified this report in Stage 1 (immutable row; ADR 0089).';
comment on column public.reports.stage2_prompt_version_id is
  'prompt_versions.id that classified this report in Stage 2 (immutable row; ADR 0089).';

create or replace function public.record_prompt_judge_score(
  p_version text,
  p_score double precision,
  p_project_id uuid default null,
  p_stage text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_ids uuid[];
begin
  if p_stage = 'judge' then
    return 0;
  end if;

  select array_agg(id) into v_ids
    from public.prompt_versions
   where version = p_version
     and project_id is not distinct from p_project_id
     and (p_stage is null or stage = p_stage)
     and stage <> 'judge';

  if coalesce(cardinality(v_ids), 0) <> 1 then
    return coalesce(cardinality(v_ids), 0);
  end if;

  update public.prompt_versions
     set avg_judge_score = (coalesce(avg_judge_score, 0) * coalesce(total_evaluations, 0) + p_score)
                           / (coalesce(total_evaluations, 0) + 1),
         total_evaluations = coalesce(total_evaluations, 0) + 1
   where id = v_ids[1];

  return 1;
end;
$fn$;

revoke execute on function public.record_prompt_judge_score(text, double precision, uuid, text) from public, anon, authenticated;
grant execute on function public.record_prompt_judge_score(text, double precision, uuid, text) to service_role;

create or replace function public.record_prompt_judge_score_by_id(
  p_prompt_version_id uuid,
  p_project_id uuid,
  p_score double precision
)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if p_score is null or p_score < 0 or p_score > 1 then
    return 0;
  end if;
  -- The row the report was served: the project's own or a global one.
  update public.prompt_versions
     set avg_judge_score = (coalesce(avg_judge_score, 0) * coalesce(total_evaluations, 0) + p_score)
                           / (coalesce(total_evaluations, 0) + 1),
         total_evaluations = coalesce(total_evaluations, 0) + 1
   where id = p_prompt_version_id
     and (project_id = p_project_id or project_id is null)
     and stage in ('stage1', 'stage2');
  return case when found then 1 else 0 end;
end;
$fn$;

revoke execute on function public.record_prompt_judge_score_by_id(uuid, uuid, double precision) from public, anon, authenticated;
grant execute on function public.record_prompt_judge_score_by_id(uuid, uuid, double precision) to service_role;

-- ---------------------------------------------------------------------------
-- 9. Drift per (stage, prompt version, model)
-- ---------------------------------------------------------------------------

create or replace function public.weekly_prompt_scores(p_project_id uuid, p_weeks integer default 6)
returns table (
  stage text,
  prompt_version_id uuid,
  prompt_version text,
  model text,
  week_start date,
  avg_score double precision,
  eval_count bigint
)
language sql
stable
set search_path = public
as $fn$
  select s.stage,
         s.version_id,
         s.version,
         coalesce(s.model, 'unknown'),
         date_trunc('week', ce.created_at)::date,
         avg(ce.judge_score)::double precision,
         count(*)
    from classification_evaluations ce
    join reports r on r.id = ce.report_id
    cross join lateral (values
      ('stage1'::text, r.stage1_prompt_version_id, r.stage1_prompt_version, r.stage1_model),
      ('stage2'::text, r.stage2_prompt_version_id, r.stage2_prompt_version, r.stage2_model)
    ) as s(stage, version_id, version, model)
   where ce.project_id = p_project_id
     and ce.created_at >= now() - make_interval(weeks => greatest(1, least(coalesce(p_weeks, 6), 26)))
     and s.version is not null
     and ce.judge_score is not null
   group by 1, 2, 3, 4, 5
   order by 1, 3, 4, 5 desc
$fn$;

revoke execute on function public.weekly_prompt_scores(uuid, integer) from public, anon, authenticated;
grant execute on function public.weekly_prompt_scores(uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 10. Nightly score rebuild keyed per stage and row
-- ---------------------------------------------------------------------------
-- reconcile_prompt_version_scores (20260421000000, cron
-- mushi-reconcile-prompt-scores-nightly) rebuilt scores by (project, version)
-- across stages, so a stage1 and a stage2 row that share a version string
-- got the same numbers, and judge rows were rebuilt too. It now resolves each
-- graded report to the row that served it: the stored row id since ADR 0089,
-- else the project's row with the same stage and version. Judge rows are
-- never scored.

create or replace function public.reconcile_prompt_version_scores()
returns table(updated_rows int, total_evaluated_across_all int)
language plpgsql
security definer
set search_path = public, pg_temp
as $reconcile$
declare
  v_updated int := 0;
  v_total   int := 0;
begin
  with served as (
    select coalesce(
             s.version_id,
             (select pv.id
                from prompt_versions pv
               where pv.project_id = ce.project_id
                 and pv.stage = s.stage
                 and pv.version = s.version
               limit 1)
           ) as prompt_version_id,
           ce.judge_score
      from classification_evaluations ce
      join reports r on r.id = ce.report_id
      cross join lateral (values
        ('stage1'::text, r.stage1_prompt_version_id, r.stage1_prompt_version),
        ('stage2'::text, r.stage2_prompt_version_id, r.stage2_prompt_version)
      ) as s(stage, version_id, version)
     where ce.judge_score is not null
       and (s.version_id is not null or s.version is not null)
  ),
  agg as (
    select prompt_version_id,
           avg(judge_score)::numeric as new_avg,
           count(*)::int             as new_count
      from served
     where prompt_version_id is not null
     group by prompt_version_id
  ),
  updated as (
    update prompt_versions pv
       set avg_judge_score   = a.new_avg,
           total_evaluations = a.new_count
      from agg a
     where pv.id = a.prompt_version_id
       and pv.stage in ('stage1', 'stage2')
       and (pv.avg_judge_score   is distinct from a.new_avg
         or pv.total_evaluations is distinct from a.new_count)
    returning pv.id
  )
  select count(*) into v_updated from updated;

  select count(*) into v_total from classification_evaluations where judge_score is not null;

  return query select v_updated, v_total;
end
$reconcile$;

revoke all on function public.reconcile_prompt_version_scores() from public, anon, authenticated;
grant execute on function public.reconcile_prompt_version_scores() to service_role, postgres;

-- ─── Lessons need a person's approval before they are served (ADR 0089 §11) ───
-- mistake-clusterer turned a cluster into a lesson on its own LLM coherence
-- score (≥ 0.75), and every lesson was served to agents (lessons.query,
-- /v1/sync/lessons, .mushi/lessons.json, MCP) at once. A lesson is now served
-- only after an owner or admin approves it (POST /v1/admin/lessons/:id/approve,
-- audited before the write). Existing lessons wait for approval too: nothing
-- is deleted, and the console lists them as "Waiting for approval".
alter table public.lessons
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by uuid;

do $lap$
begin
  if not exists (select 1 from pg_constraint where conname = 'lessons_approval_pair' and conrelid = 'public.lessons'::regclass) then
    alter table public.lessons add constraint lessons_approval_pair
      check ((approved_at is null) = (approved_by is null));
  end if;
end
$lap$;

comment on column public.lessons.approved_at is
  'When an owner or admin approved this lesson text (ADR 0089). Null: not served to agents.';

-- New text is unapproved text. A change to what agents read (the rule, the
-- anti-pattern, the summary) clears the approval unless the same write sets a
-- new one, whoever makes it: mistake-summarizer, a Prompt Lab edit, SQL.
create or replace function public.lessons_approval_guard()
returns trigger
language plpgsql
set search_path = public
as $lag$
begin
  if (new.rule_text is distinct from old.rule_text
      or new.anti_pattern is distinct from old.anti_pattern
      or new.summary_paragraph is distinct from old.summary_paragraph)
     and new.approved_at is not distinct from old.approved_at then
    new.approved_at := null;
    new.approved_by := null;
  end if;
  return new;
end
$lag$;

revoke all on function public.lessons_approval_guard() from public, anon, authenticated;

create or replace trigger trg_lessons_approval_guard
  before update on public.lessons
  for each row execute function public.lessons_approval_guard();

create index if not exists idx_lessons_project_approved
  on public.lessons (project_id)
  where approved_at is not null and retired_at is null;

-- Retrieval for lessons.query (MCP, PR review context, the console's search):
-- approved lessons only. Same signature, body and grants as before plus the
-- approval filter.
create or replace function public.match_lessons(
  query_embedding vector,
  match_threshold double precision default 0.70,
  match_count integer default 50,
  p_project_id uuid default null
)
returns table(
  id uuid, rule_text text, anti_pattern text, summary_paragraph text,
  severity lesson_severity, frequency integer, last_reinforced_at timestamptz,
  cluster_id uuid, similarity double precision
)
language sql
stable security definer
set search_path to 'public', 'private', 'extensions'
as $ml$
  select
    l.id, l.rule_text, l.anti_pattern, l.summary_paragraph,
    l.severity, l.frequency, l.last_reinforced_at, l.cluster_id,
    1 - (l.embedding <=> query_embedding) as similarity
  from lessons l
  where l.retired_at is null
    and l.approved_at is not null
    and l.embedding is not null
    and (p_project_id is null or l.project_id = p_project_id)
    and 1 - (l.embedding <=> query_embedding) > match_threshold
  order by l.embedding <=> query_embedding
  limit match_count;
$ml$;

revoke all on function public.match_lessons(vector, double precision, integer, uuid) from public, anon, authenticated;
grant execute on function public.match_lessons(vector, double precision, integer, uuid) to service_role, postgres;
