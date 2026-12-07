-- ============================================================================
-- reports (project_id, error_fingerprint) for ADR 0129's recurrence lookup
-- (2026-12-07). CREATE INDEX CONCURRENTLY cannot run inside a transaction, so
-- this file holds nothing else; on prod build it on its own (as
-- 20261207120100 was).
--
-- fast-filter asks, for a new report with a stack: is there a report of this
-- project, closed as fixed, with the same fingerprint? Partial on non-null, so
-- the index holds only reports that carried a stack.
-- Rollback: drop index concurrently if exists public.idx_reports_project_error_fingerprint;
-- ============================================================================

create index concurrently if not exists idx_reports_project_error_fingerprint
  on public.reports (project_id, error_fingerprint)
  where error_fingerprint is not null;
