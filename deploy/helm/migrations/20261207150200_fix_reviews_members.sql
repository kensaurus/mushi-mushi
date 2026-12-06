-- =============================================================================
-- fix_reviews.members (2026-12-06, release 8): a combined fix's review, per report.
--
-- A combined fix (ADR 0111) is one pull request for several reports. Its AI review was
-- judged against the first report only, so changes the other reports needed read as
-- scope creep and "does not fix the report". The review now reads every report and
-- returns one result per report: [{ report_id, outcome: fixed | not_fixed | regressed,
-- note }], lead first. NULL for a single report and for every row reviewed before this.
-- Model text (note) derived from untrusted input: shown, never acted on.
--
-- Additive and nullable; the edge code writes it and falls back to the row without it when
-- the column is missing. Apply before the edge deploy so the review reads select it.
-- ROLLBACK: alter table public.fix_reviews drop column if exists members;
-- =============================================================================

alter table public.fix_reviews
  add column if not exists members jsonb;

comment on column public.fix_reviews.members is
  'A combined fix (ADR 0111): the review''s result per report, lead first: '
  '[{report_id, outcome: fixed|not_fixed|regressed, note}]. NULL for a single report. '
  'note is model text derived from untrusted input.';
