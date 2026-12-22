-- 20261217140000_fix_role_router_budget
--
-- ADR 0140 amendment (2026-12-15): the role router is a budgeted optimum. Credit rolls over, so
-- it always has a price; the plan step is its own bandit per kind of report; the review weighs
-- recall by the change's risk tier. Additive.
--
--   model_router_pacing        the dual pacing multiplier μ per (key, pool), updated after each
--                              routed run's measured spend.
--   model_router_decisions     + λ_opp, λ_pace, the 90% interval, the kind of report, the risk
--                              tier, and the plan step's decision (ran, sampled uplift, threshold);
--                              cost_source may be 'estimated' (an unpriced model, priced at the
--                              dearest known cost for its role and pool).
--   model_router_priors        + the review's F-beta per risk tier (role-wide rows); the benchmark
--                              rows' pseudo-counts are lowered (weak priors: our own outcomes
--                              dominate as they accrue; the review bench is one noisy run).
--   project_settings.fix_plan_mode   'on' / 'off' forces the plan step; null = the optimiser.
--   model_router_plan_arms()   per kind of report: fix outcomes with and without a plan.
--   model_router_outcomes()    a skipped plan step is not a plan model's outcome.
--
-- Service role only, as before. The edge code reads every new column with a fallback.
-- Rollback: drop model_router_pacing and model_router_plan_arms; drop the added columns.
set lock_timeout = '3s';

create table if not exists public.model_router_pacing (
  key_id uuid not null,
  pool text not null check (pool in ('first', 'other')),
  mu numeric not null default 0 check (mu >= 0),
  updates integer not null default 0 check (updates >= 0),
  updated_at timestamptz not null default now(),
  primary key (key_id, pool)
);
alter table public.model_router_pacing enable row level security;
revoke all on table public.model_router_pacing from anon, authenticated;
grant all on table public.model_router_pacing to service_role;

alter table public.model_router_decisions
  add column if not exists lambda_opp numeric,
  add column if not exists lambda_pace numeric,
  add column if not exists ci_low numeric,
  add column if not exists ci_high numeric,
  add column if not exists report_kind text check (report_kind is null or char_length(report_kind) <= 40),
  add column if not exists risk_tier smallint check (risk_tier is null or risk_tier between 1 and 3),
  add column if not exists plan_ran boolean,
  add column if not exists plan_uplift numeric,
  add column if not exists plan_threshold numeric,
  -- When the run started (a writer picked before its plan step starts minutes later).
  add column if not exists run_started_at timestamptz;

alter table public.model_router_decisions drop constraint if exists model_router_decisions_cost_source_check;
alter table public.model_router_decisions add constraint model_router_decisions_cost_source_check
  check (cost_source is null or cost_source in ('measured', 'blend', 'list_price', 'estimated', 'unknown'));

alter table public.model_router_priors drop constraint if exists model_router_priors_metric_check;
alter table public.model_router_priors add constraint model_router_priors_metric_check
  check (metric in ('cursorbench', 'review_recall', 'review_precision', 'usd_per_run', 'tokens_in', 'tokens_out', 'quality_floor_ratio',
                    'review_fbeta_tier1', 'review_fbeta_tier2', 'review_fbeta_tier3'));

alter table public.project_settings
  add column if not exists fix_plan_mode text check (fix_plan_mode is null or fix_plan_mode in ('on', 'off'));

-- Weak priors (ADR 0140 amendment §4): CursorBench is worth 5 of our own outcomes, the single-run
-- review bench 2. Our outcomes dominate as they accrue.
update public.model_router_priors set weight = 5 where metric = 'cursorbench' and weight is distinct from 5;
update public.model_router_priors set weight = 2 where metric in ('review_recall', 'review_precision') and weight is distinct from 2;

insert into public.model_router_priors (roles, model_id, metric, value, weight, source, source_url, observed_on, note) values
  (array['review'], null, 'review_fbeta_tier1', 2, null, 'F-measure (van Rijsbergen 1979): beta = how many times recall counts over precision', null, '2026-12-15', 'Tier 1 (sign-in, payments, the database, server): a missed defect costs most, so recall counts twice.'),
  (array['review'], null, 'review_fbeta_tier2', 1, null, 'F-measure (van Rijsbergen 1979): beta = how many times recall counts over precision', null, '2026-12-15', 'Tier 2 (dependencies, CI, deploy): F1.'),
  (array['review'], null, 'review_fbeta_tier3', 0.5, null, 'F-measure (van Rijsbergen 1979): beta = how many times recall counts over precision', null, '2026-12-15', 'Tier 3 (everything else): a false alarm costs most, so precision counts twice.')
on conflict do nothing;

-- A report's kind (ADR 0134): how it was diagnosed x where it came from. Mirrors
-- fix_outcome_strata_counts and _shared/fix-outcome-strata.ts.
create or replace function public.model_router_report_kind(p_source text, p_stage1_model text, p_stage2_model text, p_confidence numeric, p_stage2 jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select (case
            when p_stage2_model is not null or (p_stage2 ->> 'confidence') is not null then 'stage2'
            when p_stage1_model = 'heuristic' then 'none'
            when p_stage1_model is not null then 'stage1'
            when p_confidence is not null then 'rule'
            else 'none'
          end)
      || ':' ||
         (case
            when p_source is null or p_source in ('widget', 'sdk') then 'widget'
            when p_source = 'api' then 'api'
            when p_source = 'sentry' then 'sentry'
            when p_source in ('cloudwatch', 'sdk_health') then 'alarm'
            when p_source in ('site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan',
                              'library_modernizer', 'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard',
                              'native_config', 'security_check', 'ai_scan') then 'check'
            else 'other'
          end)
$$;
revoke all on function public.model_router_report_kind(text, text, text, numeric, jsonb) from public, anon, authenticated;
grant execute on function public.model_router_report_kind(text, text, text, numeric, jsonb) to service_role;

-- Per kind of report: Cursor Cloud fixes with a finished plan and without one, judged by the write
-- rule of model_router_outcomes. A plan that failed or timed out counts as without.
create or replace function public.model_router_plan_arms(p_since timestamptz)
returns table (kind text, with_plan boolean, successes bigint, failures bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with att as (
    select public.model_router_report_kind(rp.source, rp.stage1_model, rp.stage2_model, rp.confidence::numeric, rp.stage2_analysis) as kind,
           coalesce(fa.fix_plan ->> 'status' = 'done', false) as with_plan,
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
      join public.reports rp on rp.id = fa.report_id
      left join public.fix_reviews r on r.fix_attempt_id = fa.id
      left join lateral (
        select d.decision from public.fix_decisions d where d.fix_attempt_id = fa.id order by d.created_at desc limit 1
      ) fd on true
     where fa.agent = 'cursor_cloud'
       and fa.combined_into is null
       and fa.started_at >= p_since
  )
  select a.kind, a.with_plan, count(*) filter (where a.ok), count(*) filter (where not a.ok)
    from att a where a.ok is not null
   group by a.kind, a.with_plan
$$;
revoke all on function public.model_router_plan_arms(timestamptz) from public, anon, authenticated;
grant execute on function public.model_router_plan_arms(timestamptz) to service_role;

-- As in 20261217130000, except a skipped plan step (plan_ran false) is no plan model's outcome.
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
   where d.role = 'plan' and d.plan_ran is distinct from false and a.ok is not null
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
