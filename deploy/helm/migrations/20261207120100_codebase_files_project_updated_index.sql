-- ============================================================================
-- project_codebase_files (project_id, updated_at desc) (2026-12-05). CREATE
-- INDEX CONCURRENTLY cannot run inside a transaction, so this file holds
-- nothing else; on prod build it on its own (as 20261111090100 was).
--
-- GET /v1/admin/repo/stats (query-fixes-repo.ts) asks for a project's newest indexed
-- file: project_id = $p order by updated_at desc limit 1. No index has that
-- order, so the plan reads every row of the project and sorts. EXPLAIN ANALYZE
-- 2026-12-05 on the hosted database, the largest project (31,528 rows):
-- 13,950 buffers (818 from disk), 295 ms, to return one row. The table holds
-- 116k rows with 843 MB of TOAST; the index is small (uuid + timestamptz).
-- Rollback: drop index concurrently if exists public.idx_codebase_files_project_updated;
-- ============================================================================

create index concurrently if not exists idx_codebase_files_project_updated
  on public.project_codebase_files (project_id, updated_at desc);
