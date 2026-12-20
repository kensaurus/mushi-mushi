-- 20261217130000_fix_role_router
--
-- ADR 0140: an optimiser picks the Cursor model that plans, writes and reviews each fix, behind
-- the release flag fix_role_router. Nothing in code names a model; this migration holds the data
-- it reads and writes. Additive only.
--
--   model_router_priors     benchmark evidence as published (value, source, URL, date) and the
--                           role-wide policy rows (typical tokens, quality floor). Seeded below.
--   model_router_catalog    the live GET /v1/models list, cached for a day.
--   model_router_decisions  one row per pick: model, pool, λ, quality draw, cost, candidates, and
--                           later the run's duration and its measured share of the meter.
--   model_router_outcomes() our own wins and losses per (role, model id) since a date.
--   project_settings.fix_{plan,write,review}_model  per-app overrides; null = the optimiser.
--   fix_attempts.fix_plan   the plan step of one fix (state, plan text, writer inputs).
--   fix_reviews.cursor_review, review_path   a review run on Cursor, and which path answered.
--
-- Service role only: RLS on, no policy for anyone else. The edge code reads the new columns with
-- a fallback, so deploying it before this migration changes nothing.
-- Rollback: drop the three tables and the function; drop the added columns.
set lock_timeout = '3s';

create table if not exists public.model_router_priors (
  id bigint generated always as identity primary key,
  roles text[] not null check (cardinality(roles) > 0 and roles <@ array['plan', 'write', 'review']::text[]),
  model_id text check (model_id is null or char_length(model_id) between 1 and 100),
  metric text not null check (metric in ('cursorbench', 'review_recall', 'review_precision', 'usd_per_run', 'tokens_in', 'tokens_out', 'quality_floor_ratio')),
  value numeric not null,
  weight numeric check (weight is null or weight > 0),
  params text check (params is null or char_length(params) <= 200),
  source text not null check (char_length(source) between 1 and 300),
  source_url text check (source_url is null or source_url ~ '^https://'),
  observed_on date not null,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now()
);
create unique index if not exists model_router_priors_one_observation
  on public.model_router_priors (metric, coalesce(model_id, ''), observed_on, roles);
alter table public.model_router_priors enable row level security;
revoke all on table public.model_router_priors from anon, authenticated;
grant all on table public.model_router_priors to service_role;

create table if not exists public.model_router_catalog (
  model_id text primary key check (char_length(model_id) between 1 and 100),
  info jsonb not null,
  fetched_at timestamptz not null default now()
);
alter table public.model_router_catalog enable row level security;
revoke all on table public.model_router_catalog from anon, authenticated;
grant all on table public.model_router_catalog to service_role;

create table if not exists public.model_router_decisions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  fix_attempt_id uuid references public.fix_attempts(id) on delete cascade,
  fix_review_id uuid references public.fix_reviews(id) on delete set null,
  role text not null check (role in ('plan', 'write', 'review')),
  -- optimiser: the router chose; setting: the app's per-role model; override: the dispatch named it.
  source text not null check (source in ('optimiser', 'setting', 'override')),
  model text not null check (char_length(model) between 1 and 200),
  model_id text not null check (char_length(model_id) between 1 and 100),
  pool text check (pool in ('first', 'other')),
  key_id uuid,
  lambda numeric,
  rho numeric,
  quality_mean numeric,
  quality_sample numeric,
  alpha numeric,
  beta numeric,
  cost_value numeric,
  cost_unit text check (cost_unit in ('pct', 'usd')),
  cost_source text check (cost_source in ('measured', 'blend', 'list_price', 'unknown')),
  cost_usd_prior numeric,
  candidates jsonb not null default '[]'::jsonb,
  why text check (why is null or char_length(why) <= 300),
  run_agent_id text,
  run_finished_at timestamptz,
  run_duration_ms integer,
  measured_pct numeric,
  created_at timestamptz not null default now()
);
create index if not exists model_router_decisions_attempt on public.model_router_decisions (fix_attempt_id, role);
create index if not exists model_router_decisions_project on public.model_router_decisions (project_id, created_at desc);
create index if not exists model_router_decisions_unmetered on public.model_router_decisions (key_id, run_finished_at)
  where measured_pct is null and run_finished_at is not null;
alter table public.model_router_decisions enable row level security;
revoke all on table public.model_router_decisions from anon, authenticated;
grant all on table public.model_router_decisions to service_role;

alter table public.project_settings
  add column if not exists fix_plan_model text check (fix_plan_model is null or char_length(fix_plan_model) between 1 and 200),
  add column if not exists fix_write_model text check (fix_write_model is null or char_length(fix_write_model) between 1 and 200),
  add column if not exists fix_review_model text check (fix_review_model is null or char_length(fix_review_model) between 1 and 200);

alter table public.fix_attempts add column if not exists fix_plan jsonb;
create index if not exists fix_attempts_plan_running on public.fix_attempts ((fix_plan ->> 'started_at'))
  where fix_plan ->> 'status' = 'running';

alter table public.fix_reviews
  add column if not exists cursor_review jsonb,
  add column if not exists review_path text check (review_path is null or review_path in ('api', 'cursor', 'api_fallback'));

-- Our own outcomes per (role, model id) since p_since (ADR 0140 §2):
--   write  a Cursor Cloud fix succeeded when it merged, or its PR passed CI and the review said
--          merge; it failed when the run failed, ended with no PR, the review said hold or fix
--          first, CI failed, or the PR closed unmerged. A PR folded into another (fix_decisions
--          'folded') is neither. Anything else is still open and not counted.
--   plan   the outcome of the fix its plan was written for.
--   review the verdict agreed with what happened: merge and merged, or hold / fix first and closed
--          unmerged by a person or outside Mushi Mushi. Merge then closed unmerged, or hold then
--          merged, disagreed. A close Mushi Mushi's own policy or a fold decided is not counted: it
--          may have followed the verdict, so it is no evidence for it.
create or replace function public.model_router_outcomes(p_since timestamptz)
returns table (role text, model_id text, successes bigint, failures bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with att as (
    select fa.id,
           lower(split_part(fa.llm_model, '?', 1)) as model_id,
           case
             when fa.merged_at is not null then true
             when fd.decision = 'folded' then null
             when fa.pr_url is not null and fa.check_run_conclusion = 'success' and r.verdict = 'merge' then true
             when fa.status in ('failed', 'cancelled') then false
             when fa.status = 'completed' and fa.pr_url is null then false
             when r.verdict in ('hold', 'fix_first') then false
             when fa.check_run_conclusion in ('failure', 'timed_out') then false
             when fa.pr_state = 'closed' then false
             else null
           end as ok
      from public.fix_attempts fa
      left join public.fix_reviews r on r.fix_attempt_id = fa.id
      left join lateral (
        select d.decision from public.fix_decisions d where d.fix_attempt_id = fa.id order by d.created_at desc limit 1
      ) fd on true
     where fa.agent = 'cursor_cloud'
       and fa.combined_into is null
       and fa.started_at >= p_since
       and fa.llm_model is not null
  )
  select 'write'::text, a.model_id, count(*) filter (where a.ok), count(*) filter (where not a.ok)
    from att a where a.ok is not null group by a.model_id
  union all
  select 'plan'::text, lower(d.model_id), count(*) filter (where a.ok), count(*) filter (where not a.ok)
    from public.model_router_decisions d
    join att a on a.id = d.fix_attempt_id
   where d.role = 'plan' and a.ok is not null
   group by lower(d.model_id)
  union all
  select 'review'::text, x.model_id, count(*) filter (where x.agree), count(*) filter (where not x.agree)
    from (
      select lower(split_part(r.model, '?', 1)) as model_id,
             case
               when r.verdict = 'merge' and fa.merged_at is not null then true
               when fd.decided_by_kind in ('mushi_policy', 'fold_agent') then null
               when r.verdict in ('hold', 'fix_first') and fa.pr_state = 'closed' and fa.merged_at is null then true
               when r.verdict = 'merge' and fa.pr_state = 'closed' and fa.merged_at is null then false
               when r.verdict = 'hold' and fa.merged_at is not null then false
               else null
             end as agree
        from public.fix_reviews r
        join public.fix_attempts fa on fa.id = r.fix_attempt_id
        left join lateral (
          select d.decided_by_kind from public.fix_decisions d where d.fix_attempt_id = fa.id order by d.created_at desc limit 1
        ) fd on true
       where r.verdict is not null and r.model is not null and r.created_at >= p_since
    ) x
   where x.agree is not null
   group by x.model_id
$$;
revoke all on function public.model_router_outcomes(timestamptz) from public, anon, authenticated;
grant execute on function public.model_router_outcomes(timestamptz) to service_role;

-- Evidence, as published. Weights are pseudo-counts against our own outcomes (ADR 0140 §2).
insert into public.model_router_priors (roles, model_id, metric, value, weight, source, source_url, observed_on, note) values
  (array['plan', 'write'], 'gpt-6.3-astra', 'cursorbench', 67.7, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'gemini-4-neon', 'cursorbench', 65.4, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'gpt-6.2-astra', 'cursorbench', 65.2, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'gemini-4-carbon', 'cursorbench', 61.5, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'claude-fable-5-2', 'cursorbench', 61.3, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'claude-opus-5-5', 'cursorbench', 58.1, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'gpt-6.2-sol', 'cursorbench', 57.3, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'gpt-6.1-terra', 'cursorbench', 54.6, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'claude-sonnet-5-5', 'cursorbench', 54.4, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'grok-4.7', 'cursorbench', 48.6, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'claude-haiku-5-5', 'cursorbench', 48.4, 10, 'CursorBench 4.1 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', null),
  (array['plan', 'write'], 'composer-2.5', 'cursorbench', 27.7, 10, 'CursorBench 4.0 via BenchLM', 'https://benchlm.ai/benchmarks/cursorbench', '2026-12-15', 'Scored on CursorBench 4.0, not 4.1.'),
  (array['review'], 'gpt-6.3-astra', 'review_recall', 58.8, 6, 'Kodus code-review benchmark', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', 'One run; resampling moved recall by about 20 points.'),
  (array['review'], 'gpt-6.3-astra', 'review_precision', 74.2, 6, 'Kodus code-review benchmark', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', null),
  (array['review'], 'claude-opus-5-5', 'review_recall', 29.8, 6, 'Kodus code-review benchmark', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', 'One run; resampling moved recall by about 20 points.'),
  (array['review'], 'claude-opus-5-5', 'review_precision', 75.3, 6, 'Kodus code-review benchmark', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', null),
  (array['review'], 'claude-sonnet-5-5', 'review_recall', 26.9, 6, 'Kodus code-review benchmark', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', 'One run; resampling moved recall by about 20 points.'),
  (array['review'], 'claude-sonnet-5-5', 'review_precision', 83.5, 6, 'Kodus code-review benchmark', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', null),
  (array['review'], 'gpt-6.1-sol', 'review_recall', 31.4, 6, 'Kodus code-review benchmark', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', 'One run; resampling moved recall by about 20 points.'),
  (array['review'], 'gpt-6.1-sol', 'review_precision', 92.8, 6, 'Kodus code-review benchmark', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', null),
  (array['review'], 'gpt-6.3-astra', 'usd_per_run', 4.21, null, 'Kodus code-review benchmark (list price per PR)', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', null),
  (array['review'], 'claude-opus-5-5', 'usd_per_run', 0.72, null, 'Kodus code-review benchmark (list price per PR)', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', null),
  (array['review'], 'claude-sonnet-5-5', 'usd_per_run', 0.54, null, 'Kodus code-review benchmark (list price per PR)', 'https://kodus.io/en/best-llms-for-code-review/', '2026-12-14', null),
  (array['plan'], null, 'tokens_in', 300000, null, 'Mushi Mushi estimate', null, '2026-12-15', 'Typical tokens per plan run; measured meter cost replaces it as runs accrue.'),
  (array['plan'], null, 'tokens_out', 8000, null, 'Mushi Mushi estimate', null, '2026-12-15', null),
  (array['write'], null, 'tokens_in', 1500000, null, 'Mushi Mushi estimate', null, '2026-12-15', 'Typical tokens per writer run; measured meter cost replaces it as runs accrue.'),
  (array['write'], null, 'tokens_out', 40000, null, 'Mushi Mushi estimate', null, '2026-12-15', null),
  (array['review'], null, 'tokens_in', 400000, null, 'Mushi Mushi estimate', null, '2026-12-15', 'Typical tokens per review run; measured meter cost replaces it as runs accrue.'),
  (array['review'], null, 'tokens_out', 6000, null, 'Mushi Mushi estimate', null, '2026-12-15', null),
  (array['plan', 'write', 'review'], null, 'quality_floor_ratio', 0.5, null, 'Policy, ADR 0140', null, '2026-12-15', 'A candidate whose posterior mean is under half the best is never picked.')
on conflict do nothing;
