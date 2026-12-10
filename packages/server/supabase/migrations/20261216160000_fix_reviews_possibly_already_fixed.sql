-- =============================================================================
-- Migration: 20261216160000_fix_reviews_possibly_already_fixed
-- Purpose:   Review r3 P1-3 (2026-12-10, the lead on the owner's delegation).
--            The AI PR review answers "may the bug already be fixed?" in an
--            explicit field instead of prose. Report 156e1414's second fix got
--            "hold" three times because "the drawer already has an object list
--            before View SQL and a Copy control", and Decide for me then closed
--            it and started another fix. With the field, Decide for me starts no
--            new fix: the report's approved acceptance check runs against
--            production, or a person checks (reports.custom_metadata.auto_paused,
--            no schema change there).
--
--   possibly_already_fixed  the review thinks the code the PR starts from may
--                           already do what the report asks. Never changes the
--                           verdict.
--   already_fixed_evidence  what shows it, in the review's words (<= 500 chars).
--
-- Additive only. agent-pr-review and merge-queue read and write the columns
-- only where they exist (42703 / PGRST204 fall back), so the functions may
-- deploy before this is applied. fix_reviews is service-role only: no grant.
-- =============================================================================

alter table public.fix_reviews
  add column if not exists possibly_already_fixed boolean not null default false,
  add column if not exists already_fixed_evidence text;

alter table public.fix_reviews
  drop constraint if exists fix_reviews_already_fixed_evidence_len;
alter table public.fix_reviews
  add constraint fix_reviews_already_fixed_evidence_len
  check (already_fixed_evidence is null or char_length(already_fixed_evidence) <= 1000);

comment on column public.fix_reviews.possibly_already_fixed is
  'The AI review thinks the bug may already be fixed (review r3 P1-3). Never changes the verdict; Decide for me starts no new fix.';
comment on column public.fix_reviews.already_fixed_evidence is
  'What shows the bug may already be fixed, in the review''s words. Null unless possibly_already_fixed.';
