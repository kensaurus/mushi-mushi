-- =============================================================================
-- Keep each app's promise numbers once a day (console review 2026-12-18, G1:
-- every promise showed only its current value, never a trend).
--
-- promise-snapshot computes N1–N7 for every app as GET …/promise-health does
-- and writes one metric_series row per metric per UTC day
-- (metric_name 'promise.<id>'), replacing that day's rows on a rerun.
-- retention-sweep keeps them 400 days; anomaly-detector leaves them alone.
-- 23:40 UTC: the day's last quiet slot, after the day's reports are in.
--
-- The index serves the sweep's prefix delete and the console's 30-day read.
-- ROLLBACK:
--   select cron.unschedule(jobid) from cron.job where jobname = 'mushi-promise-snapshot';
--   drop index if exists public.idx_metric_series_promise;
-- =============================================================================

create index if not exists idx_metric_series_promise
  on public.metric_series (project_id, ts)
  where metric_name like 'promise.%';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping mushi-promise-snapshot schedule';
    RETURN;
  END IF;
  IF to_regprocedure('mushi.cron_http_post(text,jsonb,integer)') IS NULL THEN
    RAISE NOTICE 'mushi.cron_http_post missing; skipping mushi-promise-snapshot schedule';
    RETURN;
  END IF;

  PERFORM cron.unschedule(jobname)
     FROM cron.job
    WHERE jobname = 'mushi-promise-snapshot';

  PERFORM cron.schedule(
    'mushi-promise-snapshot',
    '40 23 * * *',
    $cron$select mushi.cron_http_post('promise-snapshot', jsonb_build_object('trigger', 'cron'), 120000);$cron$
  );
END $$;
