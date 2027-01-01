-- ============================================================================
-- Reports keep their evidence for as long as the plan says (2027-01-01).
--
-- The daily job 'mushi-data-retention-daily' blanked the logs and the screenshot link of every
-- report at 90 days. Studio keeps 180 days and Enterprise up to 365, and the job did not look at a
-- legal hold. It also dropped the link to a stored screenshot without deleting the file.
--
-- The retention-sweep function deletes whole reports by plan, with their files, and skips a legal
-- hold. So that step goes. The clean-up of old graph edges and finished queue rows stays as it was.
-- cron.schedule with the same name updates the job in place: its id and its history stay.
--
-- Rollback: re-run the schedule call of 20260417000000. Evidence that is already gone stays gone.
-- ============================================================================

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed: mushi-data-retention-daily is not scheduled';
    return;
  end if;

  perform cron.schedule(
    'mushi-data-retention-daily',
    '0 4 * * *',
    $cron$
      with pruned_edges as (
        delete from graph_edges
         where created_at < now() - interval '180 days'
        returning 1
      ),
      pruned_queue as (
        delete from processing_queue
         where created_at < now() - interval '30 days'
           and status in ('completed', 'dead_letter')
        returning 1
      )
      insert into cron_runs (job_name, trigger, finished_at, duration_ms, status, rows_affected, metadata)
      values (
        'data-retention',
        'cron',
        now(),
        0,
        'success',
        (select count(*)::int from pruned_edges) + (select count(*)::int from pruned_queue),
        jsonb_build_object(
          'edges_pruned', (select count(*) from pruned_edges),
          'queue_pruned', (select count(*) from pruned_queue)
        )
      );
    $cron$
  );
end $$;
