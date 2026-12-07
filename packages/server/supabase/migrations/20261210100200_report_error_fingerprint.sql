-- =============================================================================
-- Migration: 20261210100200_report_error_fingerprint
-- Purpose:   ADR 0129 §4 (flag guard_recurrence_link). Two nullable columns on
--            reports:
--   - error_fingerprint: sha-256 of the error type plus the top three in-app
--     frames (file and function, no line numbers), computed by fast-filter
--     when a report carries a stack. A new report with the fingerprint of a
--     report closed as fixed is the same bug back: the old report reopens.
--   - regression_of_report_id: the fixed report a new report is a recurrence
--     of (a fingerprint match, or a person confirming a possible one).
--
-- Additive: nullable columns, no default, so no table rewrite. The index is
-- built CONCURRENTLY in 20261210100300 (it cannot run in a transaction).
-- lock_timeout keeps the ALTER from queueing behind long readers of reports.
--
-- Verify:
--   select column_name from information_schema.columns
--    where table_name = 'reports' and column_name in ('error_fingerprint', 'regression_of_report_id');
--
-- Rollback:
--   alter table public.reports drop column if exists regression_of_report_id;
--   alter table public.reports drop column if exists error_fingerprint;
-- =============================================================================

set lock_timeout = '5s';

alter table public.reports
  -- No CHECK here: validating one would scan reports under the ALTER's lock. The only
  -- writer (fast-filter, errorFingerprint) emits 64 hex characters or nothing.
  add column if not exists error_fingerprint text,
  add column if not exists regression_of_report_id uuid
    references public.reports(id) on delete set null;

comment on column public.reports.error_fingerprint is
  'ADR 0129: sha-256 hex of the error type plus the top three in-app frames (file and function, no lines). Null when the report has no stack.';
comment on column public.reports.regression_of_report_id is
  'ADR 0129: the report closed as fixed that this report is a recurrence of.';
