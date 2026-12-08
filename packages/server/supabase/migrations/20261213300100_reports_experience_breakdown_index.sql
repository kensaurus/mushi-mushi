-- ============================================================================
-- reports (project_id, eb_primary, created_at desc) for ADR 0131's "where flow
-- breaks" counts: per app, per breakdown code, newest first. CREATE INDEX
-- CONCURRENTLY cannot run inside a transaction, so this file holds nothing
-- else; on prod build it on its own (as 20261210100300 was). Needs
-- 20261213300000_reports_experience_breakdown.sql first.
--
-- Partial on non-null, so the index holds only reports with a breakdown (none
-- at apply time; it grows as release flag ebt_v1 reaches apps).
-- Rollback: drop index concurrently if exists public.idx_reports_project_eb_primary;
-- ============================================================================

create index concurrently if not exists idx_reports_project_eb_primary
  on public.reports (project_id, eb_primary, created_at desc)
  where eb_primary is not null;
