-- =============================================================================
-- fix_outcome_strata: how often fixes for each kind of report shipped (ADR 0134)
--
-- WHY: the Fix offer and every fix that starts with no person (automatic fixes, a lane picking
-- an open report, spend-down) were gated on the report's own confidence at 0.8. A read-only check
-- on 2026-12-08 over 1,929 reports with a fix attempt found that number does not rank which fixes
-- ship (rolling AUC 0.51), and that most of it is Stage 1's, not Stage 2's. What does differ is
-- the kind of report: how it was diagnosed (none, stage1, stage2, rule) x where it came from
-- (widget, api, sentry, alarm, check, other). Over the last 60 days, Stage 2 diagnoses of check
-- findings shipped clean 73% of the time and Sentry issues 18 to 23%.
--
-- The nightly judge-batch run calls fix_outcome_strata_counts(60, 28) and writes one row per kind
-- into fix_outcome_strata (_shared/fix-outcome-strata-db.ts refreshFixOutcomeStrata). The gates
-- read the table (bug-state.ts offersFix, autofix-brakes.ts certifiedFor, spend-down-worker).
--
-- Outcome: a report "shipped clean" when any fix attempt merged or shipped and that attempt's
-- signal did not come back (regressed_at null). The window is on the report's first attempt.
-- A report whose attempts are all still open and unshipped is left out: it has no outcome yet.
-- The function returns one jsonb array (grouped counts per kind, project, rounded confidence and
-- recency), so PostgREST's row cap never truncates it.
--
-- ADDITIVE: one table and one function. Nothing reads them until the code that ships with this
-- migration; an empty table makes the Fix offer lead with Fix and keeps every no-person action
-- waiting for a person (fail closed). Service role only: RLS on, no policy for anyone else.
--
-- ROLLBACK:
--   drop function if exists public.fix_outcome_strata_counts(integer, integer);
--   drop table if exists public.fix_outcome_strata;
-- Verify after apply:
--   select relrowsecurity from pg_class where relname = 'fix_outcome_strata';              -- true
--   select has_table_privilege('authenticated', 'public.fix_outcome_strata', 'select');   -- false
--   select has_function_privilege('anon', 'public.fix_outcome_strata_counts(integer, integer)', 'execute');
--                                                                                         -- false
--   select jsonb_array_length(public.fix_outcome_strata_counts(60, 28)) > 0;              -- true
-- =============================================================================

create table if not exists public.fix_outcome_strata (
  method text not null check (method in ('none', 'stage1', 'stage2', 'rule')),
  source_kind text not null check (source_kind in ('widget', 'api', 'sentry', 'alarm', 'check', 'other')),
  window_days integer not null,
  n integer not null default 0,
  shipped_ok integer not null default 0,
  projects integer not null default 0,
  top_share numeric not null default 0,
  lower_bound numeric,
  upper_bound numeric,
  auto_certified boolean not null default false,
  spend_certified boolean not null default false,
  look_first boolean not null default false,
  n_recent integer not null default 0,
  shipped_ok_recent integer not null default 0,
  word_ready boolean not null default false,
  praw_auc numeric,
  fitted_at timestamptz not null default now(),
  primary key (method, source_kind)
);

comment on table public.fix_outcome_strata is
  'Per kind of report (diagnosis method x source): fixes attempted and shipped clean in the window, '
  'exact binomial bounds, and the Fix-offer and no-person certifications (ADR 0134). Written nightly by judge-batch.';

alter table public.fix_outcome_strata enable row level security;
revoke all on table public.fix_outcome_strata from anon, authenticated;
grant all on table public.fix_outcome_strata to service_role;

create or replace function public.fix_outcome_strata_counts(p_window_days integer default 60, p_recent_days integer default 28)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with fa as (
    select report_id,
           min(created_at) as first_at,
           bool_or(merged_at is not null or shipped_at is not null) as shipped,
           bool_or((merged_at is not null or shipped_at is not null) and regressed_at is null) as ok,
           bool_or(pr_state in ('open', 'draft') or status in ('pending', 'queued', 'running')) as open_attempt
      from public.fix_attempts
     group by report_id
  ),
  r as (
    select r.project_id,
           case
             when r.stage2_model is not null then 'stage2'
             when r.stage1_model = 'heuristic' then 'none'
             when r.stage1_model is not null then 'stage1'
             when coalesce(r.confidence, (r.stage2_analysis->>'confidence')::float) is not null then 'rule'
             else 'none'
           end as method,
           case
             when r.source is null or r.source in ('widget', 'sdk') then 'widget'
             when r.source = 'api' then 'api'
             when r.source = 'sentry' then 'sentry'
             when r.source in ('cloudwatch', 'sdk_health') then 'alarm'
             when r.source in ('site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan',
                               'library_modernizer', 'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard',
                               'native_config', 'security_check', 'ai_scan') then 'check'
             else 'other'
           end as source_kind,
           round(coalesce(r.confidence, (r.stage2_analysis->>'confidence')::float)::numeric, 2) as p_raw,
           fa.first_at >= now() - make_interval(days => p_recent_days) as recent,
           fa.ok
      from public.reports r
      join fa on fa.report_id = r.id
     where fa.first_at >= now() - make_interval(days => p_window_days)
       and not (fa.open_attempt and not fa.shipped)
  ),
  g as (
    select method, source_kind, project_id, p_raw, recent, count(*)::int as n, count(*) filter (where ok)::int as shipped_ok
      from r
     group by method, source_kind, project_id, p_raw, recent
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'method', method, 'source_kind', source_kind, 'project_id', project_id,
           'p_raw', p_raw, 'recent', recent, 'n', n, 'shipped_ok', shipped_ok)), '[]'::jsonb)
    from g;
$$;

revoke all on function public.fix_outcome_strata_counts(integer, integer) from public, anon, authenticated;
grant execute on function public.fix_outcome_strata_counts(integer, integer) to service_role;

comment on function public.fix_outcome_strata_counts(integer, integer) is
  'Grouped fix outcomes per kind of report, project, rounded confidence and recency (ADR 0134). Service role only.';
