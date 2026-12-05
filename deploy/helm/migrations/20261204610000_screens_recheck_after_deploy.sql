-- ============================================================================
-- 20261204610000_screens_recheck_after_deploy
--
-- Screens "Check again after each deploy" (ADR 0110 amendment 2026-12-04).
-- Opt-in per app, off by default, turned on by an owner or admin. Each
-- minute the website check's tick looks at these apps only: after a
-- production deploy Mushi saw (deploy_observations) that is newer than the
-- app's newest check and at least 10 minutes old, it starts a check of the
-- same kind as the newest one (a website check, or signed-in pages on a
-- computer of the person's), at most one a day, as the person who turned it
-- on while they are still an owner or admin. Same budget, key and address
-- checks as a press.
--
--   project_settings.screens_recheck_after_deploy  boolean, default false
--   project_settings.screens_recheck_by            who turned it on (the
--                                                  checks run as them)
--   project_settings.screens_recheck_tried_at      when the tick last tried a
--                                                  start: a refused start is
--                                                  never retried for that deploy
--
-- ADDITIVE: two new columns, defaults keep every app off. Apply BEFORE
-- deploying api-loop: its tick reads the columns (an unreadable read starts
-- nothing).
--
-- Verify after apply:
--   select column_name, data_type, column_default from information_schema.columns
--    where table_name = 'project_settings' and column_name like 'screens_recheck%';
-- ============================================================================

ALTER TABLE public.project_settings
  ADD COLUMN IF NOT EXISTS screens_recheck_after_deploy boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS screens_recheck_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS screens_recheck_tried_at timestamptz;

COMMENT ON COLUMN public.project_settings.screens_recheck_after_deploy IS
  'Screens checks the app again after each production deploy (ADR 0110 amendment): the same kind as its newest check, at most one a day, 10 minutes after the deploy. Off by default; owners and admins turn it on.';
COMMENT ON COLUMN public.project_settings.screens_recheck_tried_at IS
  'When the tick last tried to start an automatic check, whatever came of it (budget spent, no Firecrawl key, no computer): a deploy seen at or before it is not tried again.';
COMMENT ON COLUMN public.project_settings.screens_recheck_by IS
  'The owner or admin who turned screens_recheck_after_deploy on; the automatic checks run as them (their budget reservation and audit rows), and stop when they can no longer start a check.';
