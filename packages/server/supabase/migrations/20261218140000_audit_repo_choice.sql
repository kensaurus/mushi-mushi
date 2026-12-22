-- 20261218140000_audit_repo_choice
--
-- An audit pipeline reads one of the app's linked repos (POST /v1/admin/projects/:id/audit-pipelines
-- { repoId }; left out, the primary repo as before). The run records what it read, so an audit of one
-- repo never reads as an audit of the whole app:
--
--   skill_pipeline_runs.audit_repo_url         the repo the run reads.
--   skill_pipeline_runs.audit_repo_sha         the commit every step of the run starts from (null: GitHub
--                                              did not give it, so the run read the default branch).
--   skill_pipeline_runs.audit_uncovered_repos  the app's other linked repos when the run started.
--
-- Written by the server only; the app's members can read their runs, as before. Additive. Rollback: drop the three columns.
set lock_timeout = '3s';

alter table public.skill_pipeline_runs
  add column if not exists audit_repo_url text check (audit_repo_url is null or char_length(audit_repo_url) between 1 and 500),
  add column if not exists audit_repo_sha text check (audit_repo_sha is null or audit_repo_sha ~ '^[0-9a-f]{40}$'),
  add column if not exists audit_uncovered_repos text[];
