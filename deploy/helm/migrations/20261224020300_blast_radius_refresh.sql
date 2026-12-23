-- 20261224020300_blast_radius_refresh
--
-- The job that fills blast_radius_cache ("what else is affected" in a report's
-- context and in the get_blast_radius tool) is scheduled again, once a day:
-- the graph gains a few links a day, so every 15 minutes was more than it
-- needs. The first refresh runs here, so the answers are there at once.
-- cron.schedule replaces a job of the same name. Idempotent.
-- Rollback: select cron.unschedule('refresh_blast_radius_cache');

select cron.schedule(
  'refresh_blast_radius_cache',
  '43 4 * * *',
  $$ select public.refresh_blast_radius_cache_safe(); $$
);

select public.refresh_blast_radius_cache_safe();
