-- =============================================================================
-- Migration: 20261216130000_archive_wrong_grader_evaluations
-- Purpose:   Review r2 P0-B (2026-12-10). From 2026-11-07 the judge's route
--            served a model that agreed with 8% of diagnoses (60 days, all
--            projects; Sonnet on the same work: 77%), under rules that marked a
--            Sentry diagnosis down for repro steps a Sentry event cannot have.
--            Release #1458 (deployed 2026-12-10 01:22 UTC) put the grading rules
--            in the user prompt; offline the same 15 reports went from 0/15 to
--            15/15, and the live re-grade of 69 reports agreed on 58.
--
--            Reports that are dismissed or verified cannot be graded again
--            (judge-eligibility.ts), so their old grades kept the Judge header,
--            N7 and Home's "Needs you" at 0% for two weeks on grades the team
--            had shown to be wrong.
--
--            MOVE (never delete) the evaluations made between 2026-11-07 and
--            the fix to classification_evaluations_archive with archived_reason
--            'wrong_grader_before_r2', the same way F-J1 moved the no-Stage-2
--            grades (20261208140000).
--
-- Counts (prod, read-only, 2026-12-10): 124 evaluations in that span, 110 of
-- them disagreeing; 71 inside the 14-day window.
--
-- Idempotent: a row moves once (the archive's primary key is the evaluation id,
-- and only rows not yet archived are copied). A no-op on a database without
-- these tables.
--
-- Rollback:
--   insert into public.classification_evaluations
--     select id, project_id, report_id, judge_model, judge_score, accuracy_score, severity_score, component_score,
--            repro_score, judge_reasoning, classification_agreed, suggested_correction, prompt_version, created_at,
--            updated_at, judge_fallback_used, langfuse_trace_id, disagreement_reason
--       from public.classification_evaluations_archive a
--      where a.archived_reason = 'wrong_grader_before_r2'
--        and not exists (select 1 from public.classification_evaluations e where e.id = a.id);
--   delete from public.classification_evaluations_archive where archived_reason = 'wrong_grader_before_r2';
-- =============================================================================
do $$
begin
  if to_regclass('public.classification_evaluations') is null
     or to_regclass('public.classification_evaluations_archive') is null then
    return;
  end if;

  insert into public.classification_evaluations_archive
    (id, project_id, report_id, judge_model, judge_score, accuracy_score, severity_score, component_score,
     repro_score, judge_reasoning, classification_agreed, suggested_correction, prompt_version, created_at,
     updated_at, judge_fallback_used, langfuse_trace_id, disagreement_reason, archived_reason)
  select e.id, e.project_id, e.report_id, e.judge_model, e.judge_score, e.accuracy_score, e.severity_score,
         e.component_score, e.repro_score, e.judge_reasoning, e.classification_agreed, e.suggested_correction,
         e.prompt_version, e.created_at, e.updated_at, e.judge_fallback_used, e.langfuse_trace_id,
         e.disagreement_reason, 'wrong_grader_before_r2'
    from public.classification_evaluations e
   where e.created_at >= '2026-11-07T00:00:00Z'
     and e.created_at < '2026-12-10T01:22:00Z'
     and not exists (select 1 from public.classification_evaluations_archive a where a.id = e.id);

  delete from public.classification_evaluations e
   using public.classification_evaluations_archive a
   where a.id = e.id and a.archived_reason = 'wrong_grader_before_r2';
end
$$;
