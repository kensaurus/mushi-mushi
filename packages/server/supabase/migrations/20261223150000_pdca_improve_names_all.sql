-- pdca-runner improves what a request names: a story, a project, or `all_projects`. The six-hourly
-- schedule works on every project, so it says that. Same job, same times.
-- Apply before pdca-runner is deployed; the older runner ignores the new field.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping pdca-qa-story-improve schedule';
    RETURN;
  END IF;
  IF to_regprocedure('mushi.cron_http_post(text,jsonb,integer)') IS NULL THEN
    RAISE NOTICE 'mushi.cron_http_post missing; skipping pdca-qa-story-improve schedule';
    RETURN;
  END IF;

  PERFORM cron.schedule(
    'pdca-qa-story-improve',
    '37 */6 * * *',
    $cron$select mushi.cron_http_post('pdca-runner', '{"mode":"qa_story_improve","all_projects":true}'::jsonb);$cron$
  );
END $$;
