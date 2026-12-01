-- ============================================================================
-- 20261201200000_worker_screens_capture
--
-- Screens "Capture now" for a phone app runs on the owner's own computer
-- (ADR 0079). The app's GitHub workflow only builds the debug APK and tells
-- Mushi it is ready; a local worker (`mushi work --daemon`, ADR 0048) whose
-- daemon found adb and an Android emulator claims the capture, installs the
-- APK, takes the screens and uploads them into the queued run. A GitHub
-- emulator runner is not used: the owner's runners have no KVM.
--
--   ux_runs        a queued scorecard row is a worker capture: its plan and
--                  the build live in current_progress ({ kind:
--                  'worker_capture', … }, no new column). One open worker
--                  capture per app at a time (partial unique index).
--   work_claims    kind 'capture' with ux_run_id (the queued capture run).
--   work_hosts     takes gains 'screens_capture': only a daemon that says it
--                  can drive an emulator is offered a capture.
--
-- ADDITIVE: CHECKs only widen, and the kind/target CHECK keeps every existing
-- row valid. Apply BEFORE deploying api, api-ext and api-loop: a daemon that
-- sends takes 'screens_capture' to a server whose CHECK does not list it
-- cannot register its host.
--
-- Verify after apply:
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'work_claims_kind_target'; -- has capture
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'work_hosts_takes_check';  -- has screens_capture
--   select indexname from pg_indexes where indexname in ('ux_runs_capture_queued', 'uq_ux_runs_open_worker_capture');
-- ============================================================================

-- ── work_claims ─────────────────────────────────────────────────────────────
ALTER TABLE public.work_claims DROP CONSTRAINT IF EXISTS work_claims_kind_target;
ALTER TABLE public.work_claims
  ADD CONSTRAINT work_claims_kind_target CHECK (
    (kind = 'fix' AND report_id IS NOT NULL AND merge_queue_id IS NULL AND ux_run_id IS NULL)
    OR (kind = 'conflict' AND report_id IS NULL AND merge_queue_id IS NOT NULL AND ux_run_id IS NULL)
    OR (kind = 'audit' AND report_id IS NULL AND merge_queue_id IS NULL AND ux_run_id IS NULL)
    OR (kind = 'fresh_eyes' AND report_id IS NULL AND merge_queue_id IS NULL AND ux_run_id IS NOT NULL)
    OR (kind = 'capture' AND report_id IS NULL AND merge_queue_id IS NULL AND ux_run_id IS NOT NULL)
  );

COMMENT ON COLUMN public.work_claims.ux_run_id IS
  'fresh_eyes claims: the queued first-time user test (ADR 0053 amendment). capture claims: the queued Screens capture of a phone app (ADR 0079).';

-- ── work_hosts.takes: a daemon that can drive an Android emulator ───────────
ALTER TABLE public.work_hosts DROP CONSTRAINT IF EXISTS work_hosts_takes_check;
ALTER TABLE public.work_hosts
  ADD CONSTRAINT work_hosts_takes_check CHECK (takes <@ ARRAY['fresh_eyes', 'fresh_eyes_persona', 'screens_capture']::text[]);

COMMENT ON COLUMN public.work_hosts.takes IS
  'Claim kinds beyond its lanes'' modes the daemon says it can run, from a closed list: fresh_eyes, fresh_eyes_persona (ADR 0053, 0073), screens_capture (ADR 0079: it found adb and an Android emulator). A daemon that predates the list sends none and is never offered such a claim.';

-- ── ux_runs: queued worker captures ─────────────────────────────────────────
-- Captures waiting for their build or a computer, oldest first.
CREATE INDEX IF NOT EXISTS ux_runs_capture_queued
  ON public.ux_runs (project_id, started_at)
  WHERE kind = 'scorecard' AND status = 'queued';

-- One open worker capture per app: a second "Capture now" answers the open one,
-- and the worker key's upload binds to it without naming it.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_runs_open_worker_capture
  ON public.ux_runs (project_id)
  WHERE kind = 'scorecard' AND status IN ('queued', 'running') AND (current_progress ->> 'kind') = 'worker_capture';

COMMENT ON COLUMN public.ux_runs.current_progress IS
  'Plan 021: live step of the attempt in flight (steps, last_step, files, started_at, timeout_ms); null between attempts. A website check keeps its job here ({ kind: ''site_check'' }); a phone-app capture a local worker runs (ADR 0079) its plan and build ({ kind: ''worker_capture'', pages, appId, repo, githubRunId, artifactId, buildReadyAt }).';
