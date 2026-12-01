-- =============================================================================
-- Migration: 20261201180000_pipeline_stuck_causes
-- =============================================================================
-- APPLY ORDER: before the edge functions of the same change (api-ext's
-- "Expire them" and merge-queue's automatic expiry write the new close
-- reason). Additive: one CHECK value appended, one function body replaced.
--
-- 1. reports.closed_reason gains 'expired_no_progress' (append-only, the
--    20261024010500 / 20261121120000 pattern). An expiry sets a stale waiting
--    report aside: status 'dismissed' with this reason, its old status in
--    custom_metadata.expired. It is silent (no reporter is told) and the
--    console's Undo restores the old status (_shared/report-expiry.ts).
--
-- 2. fix_attempts_stuck_reaper also ends attempts stuck in 'pending' (the
--    column default) for 24 h. It swept only 'running' and 'queued', so a
--    pending row lived forever: four did, for 33-36 days, and each kept its
--    report "in flight" (no new fix could start, Pipeline said "agent still
--    running after 6 hours"). Everything else is the body live on production
--    (20261026010000, checked with pg_get_functiondef on 2026-12-01).
--
-- 3. fix_regressions: revert PRs follow GitHub (_shared/revert-prs.ts).
--    revert_state gains 'pr_merged' and 'pr_closed'; revert_checked_at is
--    the ci-sync round-robin stamp, revert_closed_at when it was closed.
--    152 rows (42 revert PRs) read 'pr_opened' forever before this.
-- =============================================================================

-- ── 1. reports.closed_reason: append 'expired_no_progress' ──────────────────
DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['expired_no_progress'];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
    FROM pg_constraint
   WHERE conrelid = 'public.reports'::regclass
     AND conname = 'reports_closed_reason_check';
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'reports_closed_reason_check not found; refusing to guess the allowed reasons';
  END IF;

  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_vals
    FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_vals IS NULL OR array_length(v_vals, 1) = 0 THEN
    RAISE EXCEPTION 'could not read the values of reports_closed_reason_check: %', v_def;
  END IF;
  IF v_add <@ v_vals THEN
    RETURN;
  END IF;

  EXECUTE 'ALTER TABLE public.reports DROP CONSTRAINT reports_closed_reason_check';
  EXECUTE format(
    'ALTER TABLE public.reports ADD CONSTRAINT reports_closed_reason_check CHECK (closed_reason IS NULL OR closed_reason IN (%s))',
    (SELECT string_agg(quote_literal(x), ', ' ORDER BY x) FROM (SELECT DISTINCT unnest(v_vals || v_add) AS x) u)
  );
END $$;

-- ── 2. The reaper also ends attempts that never left 'pending' ──────────────
CREATE OR REPLACE FUNCTION public.fix_attempts_stuck_reaper()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_jobs    integer := 0;
  v_queued  integer := 0;
  v_count   integer := 0;
BEGIN
  -- 1. In-edge jobs whose worker stopped. A job with no attempt never reached
  --    a cloud agent, so it is in-edge by definition. Anything handed to work
  --    that outlives the worker is left alone: a cloud agent kind, or an
  --    attempt carrying an external run reference (Cursor agent, GitHub
  --    task, Claude Actions run, generic external ref) — agent-status-poll
  --    and the vendors' callbacks own those.
  WITH dead AS (
    SELECT j.id
    FROM   public.fix_dispatch_jobs j
    LEFT   JOIN public.fix_attempts fa ON fa.id = j.fix_attempt_id
    WHERE  j.status = 'running'
      AND  COALESCE(j.started_at, j.created_at) < now() - interval '30 minutes'
      AND  (
             fa.id IS NULL
          OR (    COALESCE(fa.agent, '') NOT IN ('cursor_cloud', 'github_cloud_agent', 'anthropic_managed')
              AND fa.cursor_agent_id IS NULL
              AND fa.github_task_id IS NULL
              AND fa.claude_dispatch_event_id IS NULL
              AND fa.claude_workflow_run_id IS NULL
              AND fa.external_agent_ref IS NULL)
           )
    FOR UPDATE OF j SKIP LOCKED
  )
  UPDATE public.fix_dispatch_jobs j
  SET    status = 'failed',
         error = 'Reaped: the fix worker stopped mid-run (no result after 30 min). Safe to re-dispatch.',
         finished_at = now()
  FROM   dead
  WHERE  j.id = dead.id;
  GET DIAGNOSTICS v_jobs = ROW_COUNT;

  -- 2. Jobs the sweeper has re-sent for an hour without any worker starting them.
  WITH never AS (
    SELECT j.id
    FROM   public.fix_dispatch_jobs j
    WHERE  j.status = 'queued'
      AND  j.created_at < now() - interval '60 minutes'
    FOR UPDATE OF j SKIP LOCKED
  )
  UPDATE public.fix_dispatch_jobs j
  SET    status = 'failed',
         error = 'Reaped: no fix worker picked this job up within 60 min. Safe to re-dispatch.',
         finished_at = now()
  FROM   never
  WHERE  j.id = never.id;
  GET DIAGNOSTICS v_queued = ROW_COUNT;

  -- 3. Attempts. A local agent attempt ('mcp': mushi work, submit_fix_result)
  --    runs on someone's machine for up to about an hour, so it gets 90
  --    minutes; every other attempt keeps 30.
  WITH stuck AS (
    SELECT fa.id, fa.report_id, (fa.agent = 'mcp') AS local_run, (fa.status = 'pending') AS never_started
    FROM   public.fix_attempts fa
    LEFT   JOIN public.fix_dispatch_jobs j ON j.fix_attempt_id = fa.id
    WHERE  (
             (    fa.status IN ('running', 'queued')
              AND COALESCE(fa.started_at, fa.created_at) < now() - CASE WHEN fa.agent = 'mcp' THEN interval '90 minutes' ELSE interval '30 minutes' END)
             -- 'pending' is the column default: a row nothing ever moved on.
             -- Four sat there 33-36 days (2026-12-01), each holding its report
             -- "in flight" so no new fix could start.
          OR (fa.status = 'pending' AND fa.created_at < now() - interval '24 hours')
           )
      AND  (j.id IS NULL OR j.status NOT IN ('queued', 'running'))
    FOR UPDATE OF fa SKIP LOCKED
  ),
  upd AS (
    UPDATE public.fix_attempts fa
    SET    status = 'failed',
           error = CASE WHEN stuck.never_started
                        THEN 'Reaped: this fix never started (pending for over 24 h with no run). Safe to run again.'
                        WHEN stuck.local_run
                        THEN 'Reaped: the local agent run (mushi work) sent no result within 90 min; its process stopped. Safe to run again.'
                        ELSE 'Reaped: attempt sat in ''running'' >30 min with no live dispatch job (worker crash or lost invoke). Safe to re-dispatch.'
                   END,
           completed_at = now()
    FROM   stuck
    WHERE  fa.id = stuck.id
    RETURNING stuck.report_id
  ),
  rep AS (
    UPDATE public.reports r
    SET    processing_error = 'autofix_blocked: previous fix attempt died mid-run (reaped after 30 min). Re-dispatch when ready.'
    FROM   upd
    WHERE  r.id = upd.report_id
      AND  r.status NOT IN ('fixed', 'verified', 'dismissed')
    RETURNING r.id
  )
  SELECT count(*) INTO v_count FROM upd;

  IF v_count + v_jobs + v_queued > 0 THEN
    INSERT INTO public.pipeline_runs (run_name, rows_in, rows_out, rows_blocked, finished_at)
    VALUES ('fix_attempts_stuck_reaper', v_count + v_jobs + v_queued, v_count, v_jobs + v_queued, now());
    RAISE NOTICE 'fix_attempts_stuck_reaper: reaped % attempt(s), % running job(s), % queued job(s)', v_count, v_jobs, v_queued;
  END IF;
END;
$function$;

COMMENT ON FUNCTION public.fix_attempts_stuck_reaper() IS
  'pg_cron worker (every 10 min): fails in-edge fix_dispatch_jobs running >30 min '
  'and jobs queued >60 min, then fails fix_attempts stuck running/queued with no '
  'live dispatch job (>90 min for local agent attempts, agent mcp; >30 min for the '
  'rest) and attempts still pending after 24 h, stamps the report processing_error '
  '(autofix_blocked) and logs to pipeline_runs when work was done.';

-- CREATE OR REPLACE keeps the existing ACL (postgres + service_role only);
-- restated so a fresh database matches production.
REVOKE ALL ON FUNCTION public.fix_attempts_stuck_reaper() FROM PUBLIC, anon, authenticated;

-- ── 3. fix_regressions: revert PRs follow GitHub ────────────────────────────
ALTER TABLE public.fix_regressions
  ADD COLUMN IF NOT EXISTS revert_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS revert_closed_at  timestamptz;

ALTER TABLE public.fix_regressions DROP CONSTRAINT IF EXISTS fix_regressions_revert_state_check;
ALTER TABLE public.fix_regressions
  ADD CONSTRAINT fix_regressions_revert_state_check
  CHECK (revert_state = ANY (ARRAY['none'::text, 'pr_opened'::text, 'pr_merged'::text, 'pr_closed'::text, 'not_safe'::text, 'off'::text, 'failed'::text]));

-- The ci-sync phase reads open reverts, least recently checked first.
CREATE INDEX IF NOT EXISTS fix_regressions_open_revert_idx
  ON public.fix_regressions (revert_checked_at NULLS FIRST)
  WHERE revert_state = 'pr_opened';

COMMENT ON COLUMN public.fix_regressions.revert_checked_at IS
  'When ci-sync last read the revert PR from GitHub (_shared/revert-prs.ts); NULL = never.';
COMMENT ON COLUMN public.fix_regressions.revert_closed_at IS
  'When the revert PR was seen closed without merging, or closed from the console (Undo clears it).';
