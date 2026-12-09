-- =============================================================================
-- Migration: project_settings.reporter_fix_link
-- =============================================================================
-- APPLY ORDER: ADDITIVE. Apply BEFORE deploying `api`.
-- Until it is applied, GET /v1/reporter/reports cannot read the setting and
-- treats it as OFF (no "See the fix" link), so deploying first is safe.
--
-- My reports in the SDK widget can link a fixed report to the pull request
-- that fixed it (plan A2, §I.5; `fix_url` on GET /v1/reporter/reports). That
-- PR page shows the fix, the report's summary and, for a combined fix, other
-- reports' summaries, and Mushi Mushi does not know whether the repository is
-- public. So the link is a per-project opt-in, default OFF. Project admins
-- turn it on in Notifications → Setup.
--
-- No new table, so no new RLS: project_settings keeps its existing policies.
--
-- Verification (after apply):
--   SELECT column_name, data_type, is_nullable, column_default
--   FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'project_settings'
--     AND column_name = 'reporter_fix_link';
--   -- expect: boolean, NO, false
-- =============================================================================

ALTER TABLE public.project_settings
  ADD COLUMN IF NOT EXISTS reporter_fix_link boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.project_settings.reporter_fix_link IS
  'Opt-in: My reports in the SDK widget links a fixed report to the GitHub pull request that fixed it (fix_url on GET /v1/reporter/reports). The PR page shows the report summary and, for a combined fix, other reports'' summaries; turn on only for a public repo where that is fine. Default off.';
