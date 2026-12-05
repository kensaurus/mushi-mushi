-- =============================================================================
-- fix_attempts: correct the attempts recorded as merged only through another
-- pull request (a batch that carried their change), per 20261205300100 / ADR 0119
--
-- REGRESSION (2026-12-05): a fix PR closed without merging whose change
-- shipped inside a batch PR was recorded as merged (merged_at, pr_state
-- 'merged'), e.g. glot.it #1695 closed, read as merged via #1698. 285 attempts
-- in 8 apps on 2026-12-05 08:25Z (29 shipped as-is).
--
-- APPLY ORDER: only after the release's edge deploy is verified. The code
-- before 20261205300100 scans closed attempts with merged_at null and would
-- promote these rows again (merged_at back, a second "fix merged" notice).
-- The new code skips any attempt with shipped_at.
--
-- Each one keeps shipped_at and merged_via_pr_*; its own PR was closed, so
-- merged_at null and pr_state 'closed'. As-is when the release-ship evidence was
-- the attempt's head commit. Count before and after in the release log.
--
-- Verify after apply:
--   select count(*) from fix_attempts where merged_via_pr_number is not null
--      and merged_via_pr_number is distinct from pr_number and merged_at is not null;  -- 0
--   select count(*) from fix_attempts where shipped_at is null and merged_via_pr_number is not null
--      and merged_via_pr_number is distinct from pr_number;                             -- 0
-- =============================================================================

UPDATE public.fix_attempts fa SET
  shipped_at = coalesce(fa.shipped_at, fa.merged_at),
  shipped_as_is = EXISTS (
    SELECT 1 FROM public.fix_events e
     WHERE e.fix_attempt_id = fa.id
       AND e.dedupe_key = 'release_ship:' || fa.id::text
       AND e.payload ->> 'evidence' = 'commit'
  ),
  merged_at = NULL,
  pr_state = 'closed'
 WHERE fa.merged_via_pr_number IS NOT NULL
   AND fa.merged_via_pr_number IS DISTINCT FROM fa.pr_number
   AND fa.merged_at IS NOT NULL;
