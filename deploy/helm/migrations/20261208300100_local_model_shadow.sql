-- =============================================================================
-- Local models, P0: shadow runs of small AI tasks on the app's own worker
-- (2026-12-06, release 9; ADR draft "Local and cloud models per task", decided
-- by the lead under owner delegation). Behind release flag local_model_shadow.
--
-- 1. project_settings.ai_task_policies: which small tasks an app lets a local
--    model try, as { "<function>:<stage>": { "mode": "cloud"|"shadow",
--    "model": "<local tag>" } }. Parsed closed by _shared/ai-task-policy.ts:
--    only the quick check, classify, cluster coherence and the digest; never
--    the PR review, a fix or the judge. Empty = every task on cloud (today).
-- 2. ai_infer_jobs: one shadow run waiting for a worker of that app. The cloud
--    answer already decided; the job holds the same prompt and the JSON schema.
--    Deleted when the answer arrives; anything older than a day is swept.
-- 3. ai_shadow_results: the local answer next to the incumbent's, kept 90 days
--    (retention-sweep). `agrees` is null when either side had no answer.
-- 4. model_registry: models Mushi knows beyond its built-in list, filled once a
--    day by model-registry-sync from LiteLLM's MIT model map and by operators.
--    Capabilities only: hosted prices stay in the KENSAURUS catalogue.
-- 5. ai_stage_summary(project): the console's stage table in one read.
--
-- Every table is service-role only (no client grants): the console reads
-- through the edge API, like fix_decisions (ADR 0124).
-- ROLLBACK (in this order):
--   drop function if exists public.ai_stage_summary(uuid);
--   drop table if exists public.ai_shadow_results;
--   drop table if exists public.ai_infer_jobs;
--   drop table if exists public.model_registry;
--   alter table public.project_settings drop column if exists ai_task_policies;
-- =============================================================================

alter table public.project_settings
  add column if not exists ai_task_policies jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'project_settings_ai_task_policies_object') then
    alter table public.project_settings
      add constraint project_settings_ai_task_policies_object
      check (jsonb_typeof(ai_task_policies) = 'object' and pg_column_size(ai_task_policies) <= 4096) not valid;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Shadow jobs waiting for a worker
-- ---------------------------------------------------------------------------
create table if not exists public.ai_infer_jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  report_id uuid references public.reports(id) on delete cascade,
  task text not null check (task in ('fast-filter:stage1', 'classify-report:stage2', 'mistake-clusterer:cluster-coherence', 'intelligence-report:digest')),
  model text not null check (char_length(model) between 1 and 120),
  prompt_version text,
  system_prompt text not null check (char_length(system_prompt) <= 20000),
  user_prompt text not null check (char_length(user_prompt) <= 40000),
  output_schema jsonb not null check (pg_column_size(output_schema) <= 16384),
  incumbent_output jsonb,
  incumbent_model text,
  status text not null default 'queued' check (status in ('queued', 'claimed')),
  claimed_by uuid,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_infer_jobs_project_queued on public.ai_infer_jobs (project_id, created_at) where status = 'queued';
create index if not exists idx_ai_infer_jobs_created on public.ai_infer_jobs (created_at);

alter table public.ai_infer_jobs enable row level security;
revoke all on public.ai_infer_jobs from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Local answers next to the incumbent's
-- ---------------------------------------------------------------------------
create table if not exists public.ai_shadow_results (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  report_id uuid references public.reports(id) on delete cascade,
  task text not null check (task in ('fast-filter:stage1', 'classify-report:stage2', 'mistake-clusterer:cluster-coherence', 'intelligence-report:digest')),
  model text not null check (char_length(model) between 1 and 120),
  model_digest text check (model_digest is null or char_length(model_digest) <= 100),
  host_id uuid,
  incumbent_model text,
  output jsonb check (output is null or pg_column_size(output) <= 16384),
  valid boolean not null,
  agrees boolean,
  reference_kind text not null default 'incumbent' check (reference_kind in ('incumbent', 'human', 'golden')),
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  error text check (error is null or char_length(error) <= 300),
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_shadow_results_project_task on public.ai_shadow_results (project_id, task, created_at desc);
create index if not exists idx_ai_shadow_results_created on public.ai_shadow_results (created_at);

alter table public.ai_shadow_results enable row level security;
revoke all on public.ai_shadow_results from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Models Mushi knows beyond its built-in list
-- ---------------------------------------------------------------------------
create table if not exists public.model_registry (
  key text primary key check (char_length(key) between 1 and 200),
  provider text not null check (char_length(provider) between 1 and 60),
  model_id text not null check (char_length(model_id) between 1 and 160),
  mode text check (mode is null or char_length(mode) <= 40),
  context_tokens integer check (context_tokens is null or context_tokens > 0),
  max_output_tokens integer check (max_output_tokens is null or max_output_tokens > 0),
  supports_json_schema boolean,
  supports_tools boolean,
  supports_vision boolean,
  local boolean not null default false,
  source text not null check (source in ('litellm', 'operator')),
  source_url text,
  licence text,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create index if not exists idx_model_registry_local on public.model_registry (local, provider);

alter table public.model_registry enable row level security;
revoke all on public.model_registry from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The console's stage table: one read, aggregated in the database
-- ---------------------------------------------------------------------------
create or replace function public.ai_stage_summary(p_project_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with inv as (
    select function_name, coalesce(stage, '') as stage, used_model, cost_usd, latency_ms, status,
           coalesce(execution, 'cloud') as execution
      from public.llm_invocations
     where project_id = p_project_id
       and created_at > now() - interval '30 days'
       -- Shadow runs decided nothing: they are counted under 'shadow' below, not as the stage's calls.
       and coalesce(run_mode, 'primary') <> 'shadow'
  ),
  stages as (
    select function_name, stage,
           count(*) as calls,
           count(*) filter (where status <> 'success') as failed,
           round(coalesce(sum(cost_usd), 0)::numeric, 4) as cost_usd,
           count(*) filter (where cost_usd is null) as unpriced,
           percentile_disc(0.5) within group (order by latency_ms) as p50_ms,
           percentile_disc(0.95) within group (order by latency_ms) as p95_ms,
           (select jsonb_agg(m order by m) from (select distinct i2.used_model as m from inv i2 where i2.function_name = inv.function_name and i2.stage = inv.stage) d) as models,
           count(*) filter (where execution <> 'cloud') as local_calls
      from inv
     group by function_name, stage
  ),
  shadow as (
    select task, model,
           count(*) as runs,
           count(*) filter (where valid) as valid_runs,
           count(*) filter (where agrees is not null) as compared,
           count(*) filter (where agrees) as agreed,
           percentile_disc(0.5) within group (order by latency_ms) as p50_ms,
           percentile_disc(0.95) within group (order by latency_ms) as p95_ms,
           max(created_at) as last_at
      from public.ai_shadow_results
     where project_id = p_project_id
       and created_at > now() - interval '30 days'
     group by task, model
  )
  select jsonb_build_object(
    'stages', coalesce((select jsonb_agg(to_jsonb(s) order by s.cost_usd desc, s.calls desc) from stages s), '[]'::jsonb),
    'shadow', coalesce((select jsonb_agg(to_jsonb(h) order by h.task, h.model) from shadow h), '[]'::jsonb),
    'queued', (select count(*) from public.ai_infer_jobs j where j.project_id = p_project_id)
  )
$$;

revoke all on function public.ai_stage_summary(uuid) from public, anon, authenticated;
grant execute on function public.ai_stage_summary(uuid) to service_role;
