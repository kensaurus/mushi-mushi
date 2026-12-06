-- =============================================================================
-- Migration: 20261208140000_classification_evaluations_archive_no_stage2
-- Purpose:   F-J1 (2026-12-06). The judge graded reports Stage 2 never
--            diagnosed, against a rubric that scores the component, the
--            reproduction steps and the severity (Stage 2 outputs). Those
--            evaluations read as disagreement whatever the classifier did:
--            53 of 1,648 agreed, against 306 of 520 where Stage 2 ran. They
--            made the judge look like 1.7% agreement and fed every
--            "N disagreements" badge.
--
--            1. MOVE (never delete) those evaluations to
--               classification_evaluations_archive: the same columns plus
--               archived_at and archived_reason 'no_stage2_at_judge_time'.
--            2. A trigger refuses a new evaluation of a report with no Stage 2
--               output, so the old shape cannot come back (judge-batch already
--               selects only such reports: judge-eligibility.ts onlyJudgeable).
--
-- Counts (prod, read-only, 2026-12-06): before, 2,168 evaluations (1,648 with
-- no Stage 2 output, 520 with it). After: 520 in classification_evaluations,
-- 1,648 in the archive.
--
-- Idempotent: a row moves once (the archive's primary key is the evaluation
-- id, and only rows not yet archived are copied). A no-op on a database
-- without these tables.
--
-- Rollback:
--   drop trigger if exists classification_evaluations_require_stage2 on public.classification_evaluations;
--   drop function if exists public.classification_evaluation_requires_stage2();
--   insert into public.classification_evaluations
--     select id, project_id, report_id, judge_model, judge_score, accuracy_score, severity_score, component_score,
--            repro_score, judge_reasoning, classification_agreed, suggested_correction, prompt_version, created_at,
--            updated_at, judge_fallback_used, langfuse_trace_id, disagreement_reason
--       from public.classification_evaluations_archive a
--      where a.archived_reason = 'no_stage2_at_judge_time'
--        and not exists (select 1 from public.classification_evaluations e where e.id = a.id);
--   delete from public.classification_evaluations_archive where archived_reason = 'no_stage2_at_judge_time';
-- =============================================================================

do $$
declare
  v_before integer;
  v_moved integer;
  v_after integer;
begin
  if to_regclass('public.classification_evaluations') is null or to_regclass('public.reports') is null then
    return;
  end if;

  create table if not exists public.classification_evaluations_archive (
    like public.classification_evaluations including defaults including constraints including indexes,
    archived_at timestamptz not null default now(),
    archived_reason text not null
  );
  alter table public.classification_evaluations_archive enable row level security;
  revoke all on public.classification_evaluations_archive from anon, authenticated;
  comment on table public.classification_evaluations_archive is
    'F-J1 (2026-12-06): judge evaluations moved out of classification_evaluations. archived_reason no_stage2_at_judge_time = the report had no Stage 2 output, so the judge graded fields that never existed. Service role only; nothing reads it.';

  select count(*) into v_before from public.classification_evaluations;

  insert into public.classification_evaluations_archive
  select e.*, now(), 'no_stage2_at_judge_time'
    from public.classification_evaluations e
    join public.reports r on r.id = e.report_id
   where r.stage2_analysis is null
     and not exists (select 1 from public.classification_evaluations_archive a where a.id = e.id);

  delete from public.classification_evaluations e
   using public.classification_evaluations_archive a
   where a.id = e.id and a.archived_reason = 'no_stage2_at_judge_time';
  get diagnostics v_moved = row_count;

  select count(*) into v_after from public.classification_evaluations;
  raise notice 'classification_evaluations: % before, % moved to the archive, % after', v_before, v_moved, v_after;
end $$;

-- The judge grades the classifier's Stage 2 output: an evaluation of a report without it is refused.
create or replace function public.classification_evaluation_requires_stage2()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  if not exists (select 1 from public.reports r where r.id = new.report_id and r.stage2_analysis is not null) then
    raise exception 'classification_evaluations: report % has no Stage 2 output to grade (F-J1)', new.report_id
      using errcode = 'check_violation';
  end if;
  return new;
end
$function$;

do $$
begin
  if to_regclass('public.classification_evaluations') is null then
    return;
  end if;
  drop trigger if exists classification_evaluations_require_stage2 on public.classification_evaluations;
  create trigger classification_evaluations_require_stage2
    before insert on public.classification_evaluations
    for each row execute function public.classification_evaluation_requires_stage2();
end $$;

revoke all on function public.classification_evaluation_requires_stage2() from public, anon, authenticated;
