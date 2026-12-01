/**
 * REPO STATUS — one sentence and three numbers (PageStatus, P1), from
 * /v1/admin/repo/stats. Six tiles (branches, PRs open, CI passing, CI
 * failing, merged, stuck) used to sit above the list; the words are the
 * ones lib/countDefinitions.ts defines, so "failing CI" is the same count
 * here and on Home.
 */

import { PageStatus } from '../ui'
import type { RepoStats } from './RepoStatsTypes'
import { COUNT_HINTS, failingCiTitle } from '../../lib/countDefinitions'
import { pluralizeWithCount } from '../../lib/format'
import { repoLinks } from '../../lib/statCardLinks'

interface Props {
  stats: RepoStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  statLabels?: Record<string, string>
  /** Open PRs (fix or not) whose checks passed, from the open-PR list; null until it loads. */
  readyToMerge?: number | null
  /**
   * Open PRs in the list below whose chip says "CI failing" (OpenPullRequests'
   * prCiChip); null until it loads. The tile counts these when known: it said
   * "Failing CI 0" above six "CI failing" rows (live walk 2026-12-01).
   */
  listCiFailing?: number | null
}

/**
 * @internal Exported for tests. A PR ready to merge leads: "No fix PRs open" above a list
 * that offers Merge read as a contradiction (fresh-eyes sweep 2026-11-18).
 */
export function repoSentence(stats: RepoStats, readyToMerge: number | null = null): string {
  const ready = readyToMerge && readyToMerge > 0 ? `${pluralizeWithCount(readyToMerge, 'PR')} ready to merge` : null
  if (stats.prOpen === 0) {
    if (ready) return `${ready}.`
    return stats.merged > 0 ? `No fix PRs open; ${pluralizeWithCount(stats.merged, 'fix', 'fixes')} merged.` : 'No fix PRs open.'
  }
  const fixes =
    stats.ciFailed > 0
      ? `${failingCiTitle(stats.ciFailed)}, of ${pluralizeWithCount(stats.prOpen, 'open fix PR')}`
      : `${pluralizeWithCount(stats.prOpen, 'fix PR')} open, CI green on ${stats.ciPassing}`
  return ready ? `${ready}; ${fixes}.` : `${fixes.charAt(0).toUpperCase()}${fixes.slice(1)}.`
}

/** @internal Exported for tests. The failing tile: the listed PRs when known, else the fix PRs from stats. */
export function failingTile(stats: Pick<RepoStats, 'ciFailed'>, listCiFailing: number | null, statLabel?: string): { label: string; value: number; hint: string; to?: string } {
  if (listCiFailing != null) {
    // No link: the PRs it counts are the list right below (the old link opened the fix-attempt filter, another list).
    return { label: 'PRs failing CI', value: listCiFailing, hint: 'Open pull requests listed below whose required checks fail (every check, when none are required).' }
  }
  return { label: statLabel ?? 'Failing CI', value: stats.ciFailed, hint: COUNT_HINTS.failingCi, to: repoLinks.ciFailed }
}

export function RepoSnapshotStrip({ stats, statsFetchedAt, statsValidating, statLabels, readyToMerge = null, listCiFailing = null }: Props) {
  const failing = failingTile(stats, listCiFailing, statLabels?.ciFailed)
  return (
    <PageStatus
      ariaLabel="Pull requests status"
      tone={failing.value > 0 ? 'danger' : stats.prOpen > 0 || (readyToMerge ?? 0) > 0 ? 'info' : 'ok'}
      sentence={repoSentence(stats, readyToMerge)}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      metrics={[
        {
          label: statLabels?.prOpen ?? 'Fix PRs open',
          value: stats.prOpen,
          hint: 'Open pull requests Mushi Mushi opened for a fix, whatever their CI says. The list below shows every open pull request in the repo, yours included.',
          to: repoLinks.prOpen,
        },
        {
          label: failing.label,
          value: failing.value,
          tone: failing.value > 0 ? 'danger' : 'neutral',
          hint: failing.hint,
          to: failing.to,
        },
        {
          label: statLabels?.merged ?? 'Merged',
          value: stats.merged,
          tone: stats.merged > 0 ? 'ok' : 'neutral',
          hint: 'Fix pull requests merged.',
          to: repoLinks.merged,
        },
      ]}
    />
  )
}
