-- ============================================================================
-- 20261220120000_recipe_collector_queue_cron
--
-- Master's 20261219110000_slow_daily_crons_wait_400s.sql rewrites
-- mushi-recipe-collector-daily back to an HTTP POST. On a fresh apply that
-- runs after 20261217150100_recipe_collector_queue.sql and undoes the SQL
-- enqueue. This migration puts the queue cron back: daily enqueue, gated
-- per-minute tick. Apply 20261217150100 before deploying recipe-collector;
-- until then the function falls back to the pre-queue daily loop.
-- ============================================================================

do $$
begin
  if to_regclass('cron.job') is null then
    return;
  end if;

  -- Production may refuse 20261217150100 because it is dated before migrations
  -- already applied. Do not point the crons at queue functions that are missing.
  if to_regprocedure('mushi.enqueue_daily_recipe_collection(date)') is null
     or to_regprocedure('mushi.recipe_collector_has_work()') is null then
    return;
  end if;

  if exists (select 1 from cron.job where jobname = 'mushi-recipe-collector-daily') then
    perform cron.alter_job(
      (select jobid from cron.job where jobname = 'mushi-recipe-collector-daily'),
      schedule := '35 3 * * *',
      command := $cmd$select mushi.enqueue_daily_recipe_collection();$cmd$
    );
  else
    perform cron.schedule(
      'mushi-recipe-collector-daily',
      '35 3 * * *',
      $cmd$select mushi.enqueue_daily_recipe_collection();$cmd$
    );
  end if;

  if exists (select 1 from cron.job where jobname = 'mushi-recipe-collector-tick') then
    perform cron.alter_job(
      (select jobid from cron.job where jobname = 'mushi-recipe-collector-tick'),
      schedule := '* * * * *',
      command := $cmd$select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron', 'mode', 'tick'), 150000) where mushi.recipe_collector_has_work();$cmd$
    );
  else
    perform cron.schedule(
      'mushi-recipe-collector-tick',
      '* * * * *',
      $cmd$select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron', 'mode', 'tick'), 150000) where mushi.recipe_collector_has_work();$cmd$
    );
  end if;
end
$$;
