-- =============================================================================
-- Refresh model_registry once a day (local models P0, release 9).
--
-- model-registry-sync fetches LiteLLM's MIT model map once and upserts the
-- capability rows (no prices) in batches of 500: one HTTP call and at most a
-- few thousand row writes a day, at a quiet hour. Nothing polls.
-- ROLLBACK:
--   select cron.unschedule(jobid) from cron.job where jobname = 'mushi-model-registry-sync';
-- =============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping mushi-model-registry-sync schedule';
    RETURN;
  END IF;
  IF to_regprocedure('mushi.cron_http_post(text,jsonb,integer)') IS NULL THEN
    RAISE NOTICE 'mushi.cron_http_post missing; skipping mushi-model-registry-sync schedule';
    RETURN;
  END IF;

  PERFORM cron.unschedule(jobname)
     FROM cron.job
    WHERE jobname = 'mushi-model-registry-sync';

  PERFORM cron.schedule(
    'mushi-model-registry-sync',
    '17 4 * * *',
    $cron$select mushi.cron_http_post('model-registry-sync', jsonb_build_object('trigger', 'cron'));$cron$
  );
END $$;
