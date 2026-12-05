-- ============================================================================
-- No built-in Cursor model for new apps (2026-12-05).
--
-- project_settings.cursor_default_model defaulted to 'composer-2.5' since
-- 20260521003738, so every new app's cloud fixes ran that model without
-- anyone choosing it. The code no longer has a default either: a Cursor agent
-- with no model is refused with a console reason (fix-worker, review
-- follow-ups, the merge-queue conflict agent, the Cursor plugin, skill
-- pipelines, story maps), never sent to the account default.
--
-- Existing rows keep their value; only the default for new rows changes.
-- Additive and safe in either deploy order.
-- ============================================================================

ALTER TABLE public.project_settings
  ALTER COLUMN cursor_default_model DROP DEFAULT;

COMMENT ON COLUMN public.project_settings.cursor_default_model IS
  'Cursor model slug for agent runs (id or id?param=value). No default: an empty value means no Cursor agent starts until one is chosen in Integrations > Cursor Cloud.';
