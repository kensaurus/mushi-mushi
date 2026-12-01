-- 20261201120000_site_check_tick.sql
--
-- Screens' "Check my site" runs on the server (live walk 2026-12-01: a
-- website check stopped when its page was left, because only the open
-- browser tab advanced it, POST …/ux-site-check/:runId/advance every 1.5 s).
--
-- The edge function now drives each check itself after a start or an advance
-- (EdgeRuntime.waitUntil, a loop that stops starting steps well inside the
-- 400 s worker wall clock). This tick is the safety net: every minute it asks
-- api-loop to pick up every running check that no loop holds (its lease in
-- ux_runs.current_progress has expired), and to stop a check that has run for
-- more than 3 hours, with its reason. The route answers at once (202) and does
-- the work in the background, so pg_net's 30 s timeout never cuts it.
--
--   POST /functions/v1/api-loop/v1/internal/ux-site-check/tick
--   auth: public.mushi_internal_auth_header() (requireServiceRoleAuth)
--
-- Same pattern as every cron that calls an edge function since 2026-10-21:
-- mushi.cron_http_post (30 s timeout, logged in mushi.edge_function_calls and
-- watched by mushi.edge_call_watchdog). api-loop already has verify_jwt = false.
--
-- The tick reads running scorecard runs oldest-updated first; a partial index
-- keeps that read on the few running rows instead of every past check.
--
-- Idempotent. Verify after apply:
--   select jobname, schedule, command from cron.job where jobname = 'mushi-ux-site-check-tick';
--   select fn_name, count(*) from mushi.edge_function_calls
--    where fn_name like 'api-loop/v1/internal/ux-site-check%' group by 1;

CREATE INDEX IF NOT EXISTS ux_runs_running_scorecard_updated
  ON public.ux_runs (updated_at)
  WHERE kind = 'scorecard' AND status = 'running';

-- Every minute.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping mushi-ux-site-check-tick schedule';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'mushi-ux-site-check-tick';
  PERFORM cron.schedule(
    'mushi-ux-site-check-tick',
    '* * * * *',
    $cmd$select mushi.cron_http_post('api-loop/v1/internal/ux-site-check/tick', jsonb_build_object('trigger', 'cron'));$cmd$
  );
END $$;
