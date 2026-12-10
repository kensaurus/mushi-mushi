-- =============================================================================
-- Migration: 20261216140000_breakdown_labels_grader_reason
-- Purpose:   The "Label blind" queue (ADR 0138, api/routes/breakdown-labels.ts)
--            now shows first the reports whose latest grade disagreed with
--            Stage 2's breakdown (review r3, 2026-12-10, lead, on the owner's
--            delegation), and stores that reason with the label:
--
--   queue_reason  'grader_disagreed' (the grader's latest breakdown grade
--                 disagreed with Stage 2's code, shown first), 'split' (Stage 1's
--                 first read and Stage 2 disagreed, next) or 'sample' (newest of
--                 the rest). ADR 0138's agreement is measured on 'sample' alone.
--
-- Apply before the api-more deploy that writes 'grader_disagreed': until then
-- such a label fails the old check (23514) and the save answers 500.
--
-- Verify:
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'breakdown_person_labels_queue_reason_check';
--     -- CHECK ((queue_reason = ANY (ARRAY['grader_disagreed'::text, 'split'::text, 'sample'::text])))
--
-- Rollback (only while no row says 'grader_disagreed'):
--   alter table public.breakdown_person_labels drop constraint breakdown_person_labels_queue_reason_check;
--   alter table public.breakdown_person_labels add constraint breakdown_person_labels_queue_reason_check
--     check (queue_reason in ('split', 'sample'));
-- =============================================================================

alter table public.breakdown_person_labels
  drop constraint if exists breakdown_person_labels_queue_reason_check;

alter table public.breakdown_person_labels
  add constraint breakdown_person_labels_queue_reason_check
  check (queue_reason in ('grader_disagreed', 'split', 'sample'));

comment on column public.breakdown_person_labels.queue_reason is
  'Why the queue showed the report: grader_disagreed (the grader''s latest breakdown grade disagreed with Stage 2, shown first), split (Stage 1 and Stage 2 disagreed), sample (newest of the rest). ADR 0138 agreement uses sample labels only.';
