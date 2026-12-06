-- A closed report leaves every worker queue, whatever closed it.
--
-- Since 2026-12-04 the console and MCP close paths take a report out of the
-- worker queues (functions/_shared/report-close-runs.ts, ADR 0104). The paths
-- that mark a report fixed did not: a merged fix (_shared/fix-merge.ts), a
-- worker's re-check (api/routes/work.ts, work-audit.ts) and the native-config
-- re-check. On 2026-12-06 prod held 123 queue rows for closed reports (101
-- fixed, 22 dismissed) out of 132, all queued before 2026-12-04; the lane
-- queue counts on Workers included them.
--
-- 1. A trigger on reports: a move into a closing status (dismissed, fixed,
--    resolved, verified; CLOSING_STATUSES in report-close-runs.ts) from an
--    open one deletes the report's work_queue rows. Same effect as the app's
--    close path, for every writer, SQL included.
-- 2. The rows already stranded move to public.work_queue_archive (kept, not
--    deleted), in batches of 100, with the counts in the migration log.
--
-- Idempotent: re-running moves nothing new and recreates the trigger.
--
-- Rollback (run by hand; restores the stranded rows that were moved here):
--   DROP TRIGGER IF EXISTS reports_leave_work_queue_on_close ON public.reports;
--   DROP FUNCTION IF EXISTS public.reports_leave_work_queue_on_close();
--   INSERT INTO public.work_queue (id, lane_id, project_id, report_id, position, source, added_by,
--                                  created_at, combined_report_ids, moved_from_lane, moved_reason, person_answer)
--   SELECT a.id, a.lane_id, a.project_id, a.report_id, a.position, a.source, a.added_by,
--          a.created_at, a.combined_report_ids, a.moved_from_lane, a.moved_reason, a.person_answer
--     FROM public.work_queue_archive a
--    WHERE a.archived_reason = 'report_closed_backfill'
--      AND EXISTS (SELECT 1 FROM public.work_lanes l WHERE l.id = a.lane_id)
--   ON CONFLICT DO NOTHING;
--   DELETE FROM public.work_queue_archive WHERE archived_reason = 'report_closed_backfill';

CREATE TABLE IF NOT EXISTS public.work_queue_archive (
  id uuid PRIMARY KEY,
  lane_id uuid NOT NULL,
  project_id uuid NOT NULL,
  report_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0,
  source text NOT NULL,
  added_by uuid,
  created_at timestamptz NOT NULL,
  combined_report_ids uuid[],
  moved_from_lane uuid,
  moved_reason text,
  person_answer jsonb,
  archived_at timestamptz NOT NULL DEFAULT now(),
  archived_reason text NOT NULL
);

COMMENT ON TABLE public.work_queue_archive IS
  'Worker queue rows moved out instead of deleted (housekeeping 2026-12-06): rows whose report was already closed. Service role only; restore with the rollback block in migration 20261209100000.';

ALTER TABLE public.work_queue_archive ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_queue_archive FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.reports_leave_work_queue_on_close()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN ('dismissed', 'fixed', 'resolved', 'verified')
     AND OLD.status IS DISTINCT FROM NEW.status
     AND OLD.status IS DISTINCT FROM 'dismissed'
     AND OLD.status IS DISTINCT FROM 'fixed'
     AND OLD.status IS DISTINCT FROM 'resolved'
     AND OLD.status IS DISTINCT FROM 'verified' THEN
    DELETE FROM public.work_queue q WHERE q.report_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.reports_leave_work_queue_on_close() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS reports_leave_work_queue_on_close ON public.reports;
CREATE TRIGGER reports_leave_work_queue_on_close
  AFTER UPDATE OF status ON public.reports
  FOR EACH ROW EXECUTE FUNCTION public.reports_leave_work_queue_on_close();

-- Backfill: move the rows already stranded, 100 at a time.
DO $$
DECLARE
  v_before bigint;
  v_stranded bigint;
  v_moved bigint := 0;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_before FROM public.work_queue;
  SELECT count(*) INTO v_stranded
    FROM public.work_queue q
    JOIN public.reports r ON r.id = q.report_id
   WHERE r.status IN ('dismissed', 'fixed', 'resolved', 'verified');
  LOOP
    WITH batch AS (
      SELECT q.id
        FROM public.work_queue q
        JOIN public.reports r ON r.id = q.report_id
       WHERE r.status IN ('dismissed', 'fixed', 'resolved', 'verified')
       ORDER BY q.created_at
       LIMIT 100
    ),
    moved AS (
      DELETE FROM public.work_queue q
       USING batch b
       WHERE q.id = b.id
      RETURNING q.*
    )
    INSERT INTO public.work_queue_archive (id, lane_id, project_id, report_id, position, source, added_by,
                                           created_at, combined_report_ids, moved_from_lane, moved_reason,
                                           person_answer, archived_reason)
    SELECT m.id, m.lane_id, m.project_id, m.report_id, m.position, m.source, m.added_by,
           m.created_at, m.combined_report_ids, m.moved_from_lane, m.moved_reason, m.person_answer,
           'report_closed_backfill'
      FROM moved m
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_moved := v_moved + v_n;
    EXIT WHEN v_n < 100;
  END LOOP;
  RAISE NOTICE 'work_queue: % rows before, % for closed reports, % moved to work_queue_archive, % left',
    v_before, v_stranded, v_moved, (SELECT count(*) FROM public.work_queue);
END;
$$;
