-- =============================================================================
-- skill_sources: what the last sync read, and a daily sync (issue #1399).
--
-- 1. Three columns skill-sync writes on every run:
--      last_synced_sha      the commit the sync read (the ref resolved first)
--      last_synced_version  the pack's root package.json `version`, when present
--      last_sync_stats      counts: total, synced, unchanged, skipped, failed
--    The Sources tab shows them for the app's own sources and, through
--    GET /v1/admin/skills/sources?include=shared, for the shared catalog.
--    Same rows, same RLS: the existing member policies on skill_sources cover
--    the new columns; nothing new is readable by anyone.
--
-- 2. pg_cron `mushi-skill-sync-daily` (02:50 UTC) posts to skill-sync with no
--    source_id, so every enabled source syncs. It authenticates like every
--    other mushi cron (mushi.cron_http_post → mushi_internal_auth_header, the
--    service-role bearer requireServiceRoleAuth accepts), the same credential
--    POST /v1/admin/skills/sources/:id/sync sends. An unchanged commit after a
--    clean sync costs one GitHub call (skill-sync canSkipUnchangedCommit).
--
-- Additive: apply before deploying the skill-sync and api functions that
-- write and read these columns.
--
-- Verify:
--   SELECT column_name, data_type FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'skill_sources'
--      AND column_name IN ('last_synced_sha', 'last_synced_version', 'last_sync_stats');
--   SELECT jobname, schedule, command FROM cron.job WHERE jobname = 'mushi-skill-sync-daily';
-- =============================================================================

ALTER TABLE public.skill_sources
  ADD COLUMN IF NOT EXISTS last_synced_sha text
    CHECK (last_synced_sha IS NULL OR last_synced_sha ~ '^[0-9a-f]{40}$'),
  ADD COLUMN IF NOT EXISTS last_synced_version text
    CHECK (last_synced_version IS NULL OR char_length(last_synced_version) <= 64),
  ADD COLUMN IF NOT EXISTS last_sync_stats jsonb
    CHECK (last_sync_stats IS NULL OR (jsonb_typeof(last_sync_stats) = 'object' AND octet_length(last_sync_stats::text) <= 2048));

COMMENT ON COLUMN public.skill_sources.last_synced_sha IS
  'Commit the last sync read (40-hex). skill-sync skips an unchanged commit when the last sync was clean.';
COMMENT ON COLUMN public.skill_sources.last_synced_version IS
  'Root package.json version of the pack at last_synced_sha, when the repo has one.';
COMMENT ON COLUMN public.skill_sources.last_sync_stats IS
  'Counts from the last sync: total, synced, unchanged, skipped, failed.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping mushi-skill-sync-daily schedule';
    RETURN;
  END IF;
  IF to_regprocedure('mushi.cron_http_post(text,jsonb,integer)') IS NULL THEN
    RAISE NOTICE 'mushi.cron_http_post missing; skipping mushi-skill-sync-daily schedule';
    RETURN;
  END IF;

  PERFORM cron.unschedule(jobname)
     FROM cron.job
    WHERE jobname = 'mushi-skill-sync-daily';

  PERFORM cron.schedule(
    'mushi-skill-sync-daily',
    '50 2 * * *',
    $cron$select mushi.cron_http_post('skill-sync', jsonb_build_object('trigger', 'cron'));$cron$
  );
END
$$;
