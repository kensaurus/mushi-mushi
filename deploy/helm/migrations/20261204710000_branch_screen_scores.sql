-- =============================================================================
-- 20261204710000_branch_screen_scores
--
-- Score a fix's screens on its branch (ADR 0112). When a fix changes screens,
-- a local worker serves the fix's merge-base and its head in one sandbox,
-- captures the same pages from both and uploads them into ONE scorecard run
-- (`current_progress.kind = 'branch_capture'`; page keys /__base__/<path> and
-- /__head__/<path>), so both sides share a worker, a judge and a claim. The quality
-- gate compares the two sides page by page and holds the fix on a confirmed
-- drop (screen-pair.ts).
--
--   work_hosts.takes                 + 'screens_branch': only a daemon that
--                                    serves branches in its sandbox is offered
--                                    one (keeps fix_together from 0111).
--   uq_ux_runs_open_branch_capture   one open capture per fix and head;
--                                    apart from the per-app worker_capture
--                                    index, so "Check signed-in pages" and a
--                                    phone capture never wait on a fix.
--   ux_surfaces.score_confirm        the judge's second look at a page that
--                                    fell past the hold line (noise ±0.5).
--   project_settings.screens_serve_command   how the worker serves the app
--                                    locally ("npm run dev -- --port {port}");
--                                    null = Needs you, with the field to fill.
--   project_settings.screens_signin_grant_*  the opt-in standing grant: an
--                                    owner lets automatic branch captures sign
--                                    in with the app's test accounts, with a
--                                    reason, until a date (at most 30 days).
--
-- Verify:
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'work_hosts_takes_check'; -- 6 values
--   select indexname from pg_indexes where indexname = 'uq_ux_runs_open_branch_capture';            -- 1 row
--   select column_name from information_schema.columns where table_name = 'ux_surfaces' and column_name = 'score_confirm';
--   select column_name from information_schema.columns where table_name = 'project_settings' and column_name like 'screens_%'; -- 5 rows
-- =============================================================================

ALTER TABLE public.work_hosts DROP CONSTRAINT IF EXISTS work_hosts_takes_check;
ALTER TABLE public.work_hosts
  ADD CONSTRAINT work_hosts_takes_check
    CHECK (takes <@ ARRAY['fresh_eyes', 'fresh_eyes_persona', 'screens_capture', 'screens_web', 'fix_together', 'screens_branch']::text[]);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_runs_open_branch_capture
  ON public.ux_runs (project_id, (current_progress ->> 'fix_attempt_id'), (current_progress ->> 'head_sha'))
  WHERE kind = 'scorecard' AND status IN ('queued', 'running') AND (current_progress ->> 'kind') = 'branch_capture';

-- The gate reads a fix's pair by fix and head.
CREATE INDEX IF NOT EXISTS ux_runs_branch_capture_fix
  ON public.ux_runs (project_id, (current_progress ->> 'fix_attempt_id'), (current_progress ->> 'head_sha'))
  WHERE kind = 'scorecard' AND (current_progress ->> 'kind') = 'branch_capture';

ALTER TABLE public.ux_surfaces
  ADD COLUMN IF NOT EXISTS score_confirm smallint
    CHECK (score_confirm IS NULL OR score_confirm BETWEEN 1 AND 10);

COMMENT ON COLUMN public.ux_surfaces.score_confirm IS
  'ADR 0112: the judge''s second look at a branch-capture page that fell past the app''s hold line; the gate averages it with score. Null when no second look was asked.';

ALTER TABLE public.project_settings
  ADD COLUMN IF NOT EXISTS screens_serve_command text
    CHECK (screens_serve_command IS NULL OR char_length(screens_serve_command) BETWEEN 1 AND 300),
  ADD COLUMN IF NOT EXISTS screens_signin_grant_until timestamptz,
  ADD COLUMN IF NOT EXISTS screens_signin_grant_by uuid,
  ADD COLUMN IF NOT EXISTS screens_signin_grant_reason text
    CHECK (screens_signin_grant_reason IS NULL OR char_length(screens_signin_grant_reason) BETWEEN 3 AND 500),
  ADD COLUMN IF NOT EXISTS screens_signin_granted_at timestamptz;

COMMENT ON COLUMN public.project_settings.screens_serve_command IS
  'ADR 0112: how a local worker serves this app from a checkout, in its sandbox with no secrets ({port} is replaced). Null: branch screen scores ask a person.';
COMMENT ON COLUMN public.project_settings.screens_signin_grant_until IS
  'ADR 0112: an owner''s standing grant (opt-in, audited) lets automatic branch captures sign in with this app''s test accounts on its own worker until then (30 days at most). Null or past: captures run signed out.';
