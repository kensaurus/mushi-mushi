-- =============================================================================
-- 20261205190000_report_cards_keep_automated
--
-- ADR 0120 (release 5): findings from automated checks (screen reviews, code
-- and site audits, Sentry) below high severity no longer get their own card in
-- an app's team channel unless the app turns `report.automated` on
-- (_shared/team-card-gate.ts; Integrations > Notifications).
--
-- Upgrade (public OSS rule, 2026-12-05): an app that already posts to a team
-- channel (Slack, Discord or Teams) keeps getting those cards: it gets
-- `report.automated = true` written down. Apps without a channel, and apps set
-- up later, start with it off. An app that already chose a value keeps it.
-- Hosted, 2026-12-05: 3 of 19 apps have a channel, 0 have the key.
--
-- Safe in either deploy order: the code before release 5 never reads the key.
--
-- Verify after apply:
--   select count(*) from project_settings
--    where (slack_webhook_url is not null or slack_channel_id is not null
--           or discord_webhook_url is not null or teams_webhook_url is not null)
--      and not (coalesce(notification_prefs, '{}'::jsonb) ? 'report.automated');   -- 0
--
-- ROLLBACK: the rows it changed are kept in an internal table (schema mushi,
-- no client grants). Down path:
--   UPDATE public.project_settings ps SET notification_prefs = b.notification_prefs
--     FROM mushi.project_settings_pre_20261205190000 b WHERE b.project_id = ps.project_id;
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS mushi;
CREATE TABLE IF NOT EXISTS mushi.project_settings_pre_20261205190000 (
  project_id         uuid PRIMARY KEY,
  notification_prefs jsonb,
  saved_at           timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE mushi.project_settings_pre_20261205190000 FROM PUBLIC, anon, authenticated;

INSERT INTO mushi.project_settings_pre_20261205190000 (project_id, notification_prefs)
SELECT ps.project_id, ps.notification_prefs
  FROM public.project_settings ps
 WHERE (ps.slack_webhook_url IS NOT NULL OR ps.slack_channel_id IS NOT NULL
        OR ps.discord_webhook_url IS NOT NULL OR ps.teams_webhook_url IS NOT NULL)
   AND NOT (coalesce(ps.notification_prefs, '{}'::jsonb) ? 'report.automated')
ON CONFLICT (project_id) DO NOTHING;

UPDATE public.project_settings ps
   SET notification_prefs = coalesce(ps.notification_prefs, '{}'::jsonb) || '{"report.automated": true}'::jsonb
  FROM mushi.project_settings_pre_20261205190000 b
 WHERE b.project_id = ps.project_id
   AND NOT (coalesce(ps.notification_prefs, '{}'::jsonb) ? 'report.automated');
