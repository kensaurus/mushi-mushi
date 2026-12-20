-- A deploy run's end, so "live since" is when the deploy finished (2026-12-17).
--
-- ci_jobs
--   run_updated_at  GitHub's updated_at for the job's run, written only by a job list read after
--                   the run completed (null while it runs, and never written by a one-job re-read).
--                   A row holding the run's current end means every job of the run is stored:
--                   the collector stops re-reading the run, and fix-live counts it as a deploy.
--
-- Additive. The collector and fix-verifier read this column, so apply it before deploying them.
-- Changes no row.
alter table public.ci_jobs
  add column if not exists run_updated_at timestamptz;

comment on column public.ci_jobs.run_updated_at is
  'GitHub run updated_at, from a job list read after the run completed; null otherwise. Set means the run''s jobs are all stored.';
