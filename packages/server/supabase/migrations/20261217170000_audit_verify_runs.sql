-- 20261217170000_audit_verify_runs
--
-- An audit pipeline can verify another audit run's answer (POST /v1/admin/projects/:id/audit-pipelines
-- { verifyRunId }). The verification never uses a model of the family that wrote the answer: the role
-- router excludes that family (avoidFamily, like a review never shares the writer's family), and with
-- no candidate outside it the step fails with that reason instead of a same-family pick.
--
--   skill_pipeline_runs.verifies_run_id   the audit run whose stored answer this run verifies.
--   skill_pipeline_runs.avoid_family      the model family never picked for this run (set by the route
--                                         from the verified run's model, never from the caller).
--
-- Service role only, as before. Additive. Rollback: drop the two columns.
set lock_timeout = '3s';

alter table public.skill_pipeline_runs
  add column if not exists verifies_run_id uuid references public.skill_pipeline_runs(id) on delete set null,
  add column if not exists avoid_family text check (avoid_family is null or char_length(avoid_family) between 1 and 40);
