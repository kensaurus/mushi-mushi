/**
 * FILE: apps/admin/src/lib/ciFailingCount.ts
 * PURPOSE: The one "fix PRs failing CI" number (ADR 0131 N4: one number, one
 *          source). Every place that shows it reads this selector: the Repo
 *          status line and tile, the Repo banner, the sidebar badge and its
 *          section rollup, and the Fixes "How Autofix works" CI stage.
 *
 * The source is the server: `ciFailed` from GET /v1/admin/repo/stats, counted
 * by `_shared/repo-branch-counts.ts` (open fix PRs whose own CI failed on the
 * code; a draft and a stopped test machine do not count). A page that only
 * has fix-attempt rows counts them with the same rule (`ciFailingFromRows`,
 * via lib/repoBranches.ts, which mirrors the server per row).
 *
 * REGRESSION: the Repo tile counted every open PR in the repo list (yours
 * included, drafts included) while its own sentence, the banner and the
 * sidebar counted fix PRs, so one page said "2 fix PRs failing CI" beside
 * "PRs failing CI 6". The Fixes guide said "3 failing" for 3 PRs whose CI was
 * still running (prsOpen - prsCiPassing).
 */

import type { RepoStats } from '../components/repo/RepoStatsTypes'
import { countRepoFilters, type RepoBranchLike } from './repoBranches'

/** Open fix PRs failing CI, from the server's count; 0 before it loads. */
export function ciFailingCount(source: Pick<RepoStats, 'ciFailed'> | null | undefined): number {
  const n = source?.ciFailed
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
}

/** The same count over fix-attempt rows, by the server's per-row rule. */
export function ciFailingFromRows(rows: readonly RepoBranchLike[]): number {
  return countRepoFilters(rows).ci_failed
}
