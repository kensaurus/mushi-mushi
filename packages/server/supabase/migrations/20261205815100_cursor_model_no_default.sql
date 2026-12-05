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
--
-- Upgrade (public OSS rule, 2026-12-05): an app that exists now, has a Cursor
-- key (its own or its organization's) and an empty model ran composer-2.5
-- through the old code default. It gets that model written down, so its fixes
-- keep running as before; its owner changes it in Integrations > Cursor Cloud.
-- Count before and after in the release log (hosted, 2026-12-05: 0 of 19 rows
-- empty, every row had the old column default).
--
-- Verify after apply:
--   select count(*) from project_settings ps join projects p on p.id = ps.project_id
--     left join organization_integration_settings o on o.organization_id = p.organization_id
--    where coalesce(trim(ps.cursor_default_model), '') = ''
--      and (ps.cursor_api_key_ref is not null or o.cursor_api_key_ref is not null);   -- 0
--
-- ROLLBACK of the backfill: the rows it filled are kept in an internal table
-- (schema mushi, no client grants). Down path:
--   UPDATE public.project_settings ps SET cursor_default_model = b.cursor_default_model
--     FROM mushi.project_settings_pre_20261205815100 b WHERE b.project_id = ps.project_id;
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS mushi;
CREATE TABLE IF NOT EXISTS mushi.project_settings_pre_20261205815100 (
  project_id           uuid PRIMARY KEY,
  cursor_default_model text,
  saved_at             timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE mushi.project_settings_pre_20261205815100 FROM PUBLIC, anon, authenticated;

INSERT INTO mushi.project_settings_pre_20261205815100 (project_id, cursor_default_model)
SELECT ps.project_id, ps.cursor_default_model
  FROM public.project_settings ps
  JOIN public.projects p ON p.id = ps.project_id
  LEFT JOIN public.organization_integration_settings o ON o.organization_id = p.organization_id
 WHERE coalesce(trim(ps.cursor_default_model), '') = ''
   AND (ps.cursor_api_key_ref IS NOT NULL OR o.cursor_api_key_ref IS NOT NULL)
ON CONFLICT (project_id) DO NOTHING;

UPDATE public.project_settings ps
   SET cursor_default_model = 'composer-2.5'
  FROM mushi.project_settings_pre_20261205815100 b
 WHERE b.project_id = ps.project_id
   AND coalesce(trim(ps.cursor_default_model), '') = '';

ALTER TABLE public.project_settings
  ALTER COLUMN cursor_default_model DROP DEFAULT;

COMMENT ON COLUMN public.project_settings.cursor_default_model IS
  'Cursor model slug for agent runs (id or id?param=value). No default: an empty value means no Cursor agent starts until one is chosen in Integrations > Cursor Cloud.';
