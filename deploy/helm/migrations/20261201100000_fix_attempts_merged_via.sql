-- =============================================================================
-- 20261201100000_fix_attempts_merged_via
--
-- Release-train fixes (console batch 4, W1). Owners ship work as one release
-- branch and one squash-merged PR, then close the fix PRs it folded in. Mushi
-- read those fix PRs as "closed without merging": the bug stayed open and
-- Clean up offered the branch (live walk 2026-12-01: #1214 shipped in #1217).
--
-- _shared/fix-release-ship.ts now records such a fix as merged (merged_at =
-- the release's merge time, source 'release_train') and keeps which PR
-- shipped it:
--
--   fix_attempts.merged_via_pr_number   the merged PR that carried the fix (1217)
--   fix_attempts.merged_via_pr_url      its URL
--
-- Both stay NULL for a fix whose own PR merged. Clean up says "Shipped in
-- #1217" from them; the usage event and the fix timeline carry the same.
--
-- ADDITIVE and idempotent: nullable columns only, no backfill (ci-sync's
-- `release_ships` backfill fills them). The code writes them in a separate
-- update and reads them with a fallback, so it runs before or after this.
--
-- Verify after apply:
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'fix_attempts'
--      and column_name in ('merged_via_pr_number', 'merged_via_pr_url');   -- 2 rows
-- =============================================================================

ALTER TABLE public.fix_attempts
  ADD COLUMN IF NOT EXISTS merged_via_pr_number integer,
  ADD COLUMN IF NOT EXISTS merged_via_pr_url text;

COMMENT ON COLUMN public.fix_attempts.merged_via_pr_number IS
  'The merged PR (a release PR) that shipped this fix when its own PR was closed without merging. NULL when its own PR merged.';
COMMENT ON COLUMN public.fix_attempts.merged_via_pr_url IS
  'URL of merged_via_pr_number.';

-- The release check revisits closed, unmerged fixes (ci-sync phase 3).
CREATE INDEX IF NOT EXISTS fix_attempts_closed_unmerged_idx
  ON public.fix_attempts (updated_at)
  WHERE pr_state = 'closed' AND merged_at IS NULL;
