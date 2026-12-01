-- =============================================================================
-- Migration: 20261202110000_bugs_trail_and_live
-- =============================================================================
-- APPLY ORDER: before the edge functions of the same change. `api` writes
-- reports.closed_via on a dismiss, and fix-verifier writes the fix_attempts
-- live columns and `workflow_run` deploy observations. Additive only: new
-- nullable columns, one CHECK value appended, one trigger, one function. No
-- row is rewritten here (the old web vitals move is a separate script).
--
-- Owner's re-check, night of 1 Dec 2026 (Bugs, Progress, Fixes):
--
-- 1. R7: "dismissed 131 (28%)" mixed three kinds of close. A dismiss now
--    records how it happened (reports.closed_via) and when (closed_at):
--      person     one bug at a time, by a person (the bug page, Slack)
--      bulk       many at once (Bugs list bulk bar, What's stuck buttons)
--      agent      a coding agent through MCP
--      automatic  Mushi's own clean-up (duplicates, the code-audit cap,
--                 Sentry closing its issue)
--      expiry     set aside after 30 days with no progress
--    The app writes person / bulk / agent / automatic. The trigger stamps
--    closed_at, fills expiry and automatic from the close reason when the app
--    said nothing, and clears both when a report leaves `dismissed`. Before
--    this, only the What's stuck expiry was told apart (by its close reason);
--    report_bulk_mutations holds the ids of Bugs-list bulk changes, and no
--    path recorded a What's stuck "Not a code bug" press per report.
--
--    report_dismissal_breakdown(project_ids) splits the dismissed bugs into
--    the three figures Progress shows. A close with no closed_via (every one
--    before this migration) is estimated: three or more closes of one app in
--    the same minute count as bulk. The function says how many it estimated.
--
-- 2. R10: a merged fix never reached "Live". Bug 5b386672 (mushi-mushi, PR
--    #1214 merged through release batch #1217 on 21 Nov) still said "has not
--    seen it in production" on 1 Dec, though the GitHub deployment of #1217's
--    merge commit was recorded 2 minutes after the merge. fix-verifier now
--    proves each merged fix live (fix-live.ts) and stores what proved it:
--      merge_commit_sha  the commit that landed on the default branch (the
--                        batch PR's when it merged through one)
--      live_at           when the first production deploy containing it ran
--      live_commit       the deployed commit that contains it
--      live_source       github_deployment, version_json, webhook, workflow_run
--      live_checked_at   the last check that found no deploy yet
--
-- 3. deploy_observations.source gains 'workflow_run': a successful deploy
--    workflow run on the default branch, mirrored from ci_jobs. glot.it ships
--    through GitHub Actions to S3 and CloudFront with no GitHub deployment,
--    so Progress said "no deploy recorded in 14 days" beside 51 green
--    "Deploy to S3 + CloudFront" runs.
--
-- 4. R8: Signals emptied with no trail. signal_trail(project_ids, since)
--    counts, per hour, the guesses that left the Signals tab: promoted to a
--    bug, dismissed by a person, cleared by Mushi's own clean-up, or past
--    their 14 days. On glot.it, 1 Dec: 1 promoted (00:53 UTC), 8 rage-click
--    guesses dismissed (01:04 to 01:08), 134 code-audit guesses past 14 days
--    (the 04:41 expire_signals run).
-- =============================================================================

-- ── 1. How and when a report was dismissed ──────────────────────────────────
ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS closed_via text,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_closed_via_check') THEN
    ALTER TABLE public.reports ADD CONSTRAINT reports_closed_via_check
      CHECK (closed_via IS NULL OR closed_via IN ('person', 'bulk', 'agent', 'automatic', 'expiry'));
  END IF;
END $$;

COMMENT ON COLUMN public.reports.closed_via IS
  'How a dismissed report was closed: person (one at a time), bulk, agent (MCP), automatic (Mushi''s own clean-up), expiry (set aside after 30 days). Null before 2026-12-02 and on reports that are not dismissed. Progress splits the dismissed measure by it.';
COMMENT ON COLUMN public.reports.closed_at IS
  'When the report was last dismissed (reports_stamp_close). Null when it is not dismissed.';

CREATE OR REPLACE FUNCTION public.reports_stamp_close()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'dismissed' AND OLD.status IS DISTINCT FROM 'dismissed' THEN
    NEW.closed_at := now();
    -- The app said nothing about how: read it from the close reason.
    IF NEW.closed_via IS NOT DISTINCT FROM OLD.closed_via THEN
      NEW.closed_via := CASE
        WHEN NEW.closed_reason = 'expired_no_progress' THEN 'expiry'
        WHEN NEW.closed_reason IN ('duplicate', 'deferred_over_cap') THEN 'automatic'
        ELSE NULL
      END;
    END IF;
  ELSIF NEW.status IS DISTINCT FROM 'dismissed' AND OLD.status = 'dismissed' THEN
    NEW.closed_at := NULL;
    NEW.closed_via := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS reports_stamp_close ON public.reports;
CREATE TRIGGER reports_stamp_close
  BEFORE UPDATE OF status ON public.reports
  FOR EACH ROW EXECUTE FUNCTION public.reports_stamp_close();

-- The three dismissed figures Progress shows, over the same rows as the Bugs
-- page's All and Dismissed chips: bugs (lane 'bug'), not a test, sample or
-- seed report, any age.
CREATE OR REPLACE FUNCTION public.report_dismissal_breakdown(p_project_ids uuid[])
RETURNS TABLE (bugs bigint, dismissed bigint, by_person bigint, in_bulk bigint, set_aside bigint, estimated bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public', 'pg_catalog'
AS $$
  WITH b AS (
    SELECT r.project_id, r.status, r.closed_reason, r.closed_via, coalesce(r.closed_at, r.updated_at) AS closed_time
      FROM public.reports r
     WHERE r.project_id = ANY (p_project_ids)
       AND r.lane = 'bug'
       AND (r.custom_metadata->>'source' IS NULL
            OR r.custom_metadata->>'source' NOT IN ('admin_test_report', 'mushi-marketing-seed', 'mushi_sample'))
  ),
  d AS (
    SELECT b.*,
           count(*) OVER (
             PARTITION BY b.project_id, date_trunc('minute', b.closed_time), (b.closed_reason = 'expired_no_progress')
           ) AS same_minute
      FROM b
     WHERE b.status = 'dismissed'
  ),
  k AS (
    SELECT CASE
             WHEN closed_via = 'expiry' OR closed_reason = 'expired_no_progress' THEN 'set_aside'
             WHEN closed_via IN ('bulk', 'agent', 'automatic') THEN 'bulk'
             WHEN closed_via = 'person' THEN 'person'
             WHEN closed_reason IN ('duplicate', 'deferred_over_cap') THEN 'bulk'
             WHEN same_minute >= 3 THEN 'bulk'
             ELSE 'person'
           END AS kind,
           (closed_via IS NULL AND closed_reason IS DISTINCT FROM 'expired_no_progress') AS guessed
      FROM d
  )
  SELECT (SELECT count(*) FROM b),
         (SELECT count(*) FROM d),
         count(*) FILTER (WHERE kind = 'person'),
         count(*) FILTER (WHERE kind = 'bulk'),
         count(*) FILTER (WHERE kind = 'set_aside'),
         count(*) FILTER (WHERE guessed)
    FROM k;
$$;

-- Service role only (CREATE FUNCTION grants anon by default); the route checks access.
REVOKE ALL ON FUNCTION public.report_dismissal_breakdown(uuid[]) FROM public;
REVOKE ALL ON FUNCTION public.report_dismissal_breakdown(uuid[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_dismissal_breakdown(uuid[]) TO service_role;
REVOKE ALL ON FUNCTION public.reports_stamp_close() FROM public;
REVOKE ALL ON FUNCTION public.reports_stamp_close() FROM anon, authenticated;

-- ── 2. A merged fix, proven live ────────────────────────────────────────────
ALTER TABLE public.fix_attempts
  ADD COLUMN IF NOT EXISTS merge_commit_sha text,
  ADD COLUMN IF NOT EXISTS live_at timestamptz,
  ADD COLUMN IF NOT EXISTS live_commit text,
  ADD COLUMN IF NOT EXISTS live_source text,
  ADD COLUMN IF NOT EXISTS live_checked_at timestamptz;

COMMENT ON COLUMN public.fix_attempts.merge_commit_sha IS
  'The commit that landed on the default branch: the release batch PR''s merge commit when the fix merged through one (merged_via_pr_number), else its own PR''s. fix-live.ts.';
COMMENT ON COLUMN public.fix_attempts.live_at IS
  'When the first production deploy that contains merge_commit_sha ran. The bug reads "Live since" this. Null until fix-verifier proves it.';
COMMENT ON COLUMN public.fix_attempts.live_commit IS 'The deployed commit that contains the fix (equal to merge_commit_sha or a descendant of it).';
COMMENT ON COLUMN public.fix_attempts.live_source IS 'deploy_observations.source of the deploy that proved it live.';
COMMENT ON COLUMN public.fix_attempts.live_checked_at IS 'The last check that found no deploy containing the fix yet (fix-verifier re-checks after 15 minutes).';

CREATE INDEX IF NOT EXISTS fix_attempts_merged_not_live_idx
  ON public.fix_attempts (merged_at DESC)
  WHERE merged_at IS NOT NULL AND live_at IS NULL;

-- ── 3. deploy_observations.source: append 'workflow_run' ────────────────────
DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['workflow_run'];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
    FROM pg_constraint
   WHERE conrelid = 'public.deploy_observations'::regclass
     AND conname = 'deploy_observations_source_check';
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'deploy_observations_source_check not found; refusing to guess the allowed sources';
  END IF;

  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_vals
    FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_vals IS NULL OR array_length(v_vals, 1) = 0 THEN
    RAISE EXCEPTION 'could not read the values of deploy_observations_source_check: %', v_def;
  END IF;
  IF v_add <@ v_vals THEN
    RETURN;
  END IF;

  EXECUTE 'ALTER TABLE public.deploy_observations DROP CONSTRAINT deploy_observations_source_check';
  EXECUTE format(
    'ALTER TABLE public.deploy_observations ADD CONSTRAINT deploy_observations_source_check CHECK (source IN (%s))',
    (SELECT string_agg(quote_literal(x), ', ' ORDER BY x) FROM (SELECT DISTINCT unnest(v_vals || v_add) AS x) u)
  );
END $$;

-- ── 4. The Signals trail ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.signal_trail(p_project_ids uuid[], p_since timestamptz)
RETURNS TABLE (hour timestamptz, promoted bigint, dismissed bigint, cleared bigint, expired bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public', 'pg_catalog'
AS $$
  WITH e AS (
    -- A promoted guess is a bug now (lane 'bug'), whatever happened to it after.
    SELECT date_trunc('hour', r.signal_promoted_at) AS h, 'promoted' AS k
      FROM public.reports r
     WHERE r.project_id = ANY (p_project_ids)
       AND r.signal_promoted_at >= p_since
    UNION ALL
    SELECT date_trunc('hour', coalesce(r.closed_at, r.updated_at)),
           CASE WHEN r.closed_via = 'automatic' OR r.closed_reason IN ('duplicate', 'deferred_over_cap') THEN 'cleared' ELSE 'dismissed' END
      FROM public.reports r
     WHERE r.project_id = ANY (p_project_ids)
       AND r.lane = 'signal'
       AND r.status = 'dismissed'
       AND coalesce(r.closed_at, r.updated_at) >= p_since
    UNION ALL
    SELECT date_trunc('hour', r.signal_expired_at), 'expired'
      FROM public.reports r
     WHERE r.project_id = ANY (p_project_ids)
       AND r.lane = 'signal'
       AND r.status <> 'dismissed'
       AND r.signal_expired_at >= p_since
  )
  SELECT h,
         count(*) FILTER (WHERE k = 'promoted'),
         count(*) FILTER (WHERE k = 'dismissed'),
         count(*) FILTER (WHERE k = 'cleared'),
         count(*) FILTER (WHERE k = 'expired')
    FROM e
   GROUP BY h
   ORDER BY h DESC;
$$;

REVOKE ALL ON FUNCTION public.signal_trail(uuid[], timestamptz) FROM public;
REVOKE ALL ON FUNCTION public.signal_trail(uuid[], timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signal_trail(uuid[], timestamptz) TO service_role;
