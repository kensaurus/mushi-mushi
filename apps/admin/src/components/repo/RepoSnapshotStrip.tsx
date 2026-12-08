/**
 * FILE: apps/admin/src/components/repo/RepoSnapshotStrip.tsx
 * PURPOSE: REPO STATUS — one sentence and three numbers (PageStatus, P1), from
 *          /v1/admin/repo/stats. The words are the ones lib/countDefinitions.ts
 *          defines, and the failing number is lib/ciFailingCount.ts, so "fix PRs
 *          failing CI" is the same count here, in the banner and in the sidebar.
 * REGRESSION (ADR 0131 N4): the tile used to count every open PR in the list
 *          below (other people's PRs and drafts too) while the sentence beside
 *          it counted fix PRs: "2 fix PRs failing CI" next to "PRs failing CI 6".
 *          Each listed PR shows its own CI chip; the tile counts fix PRs only.
 */

import { PageStatus } from '../ui'
import type { RepoStats } from './RepoStatsTypes'
import { COUNT_HINTS, failingCiTitle } from '../../lib/countDefinitions'
import { ciFailingCount } from '../../lib/ciFailingCount'
import { pluralizeWithCount } from '../../lib/format'
import { repoLinks } from '../../lib/statCardLinks'

interface Props {
  stats: RepoStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  statLabels?: Record<string, string>
  /** Open PRs (fix or not) whose checks passed, from the open-PR list; null until it loads. */
  readyToMerge?: number | null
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
  const failing = ciFailingCount(stats)
  const fixes =
    failing > 0
      ? `${failingCiTitle(failing)}, of ${pluralizeWithCount(stats.prOpen, 'open fix PR')}`
      : `${pluralizeWithCount(stats.prOpen, 'fix PR')} open, CI green on ${stats.ciPassing}`
  return ready ? `${ready}; ${fixes}.` : `${fixes.charAt(0).toUpperCase()}${fixes.slice(1)}.`
}

/** @internal Exported for tests. The failing tile: open fix PRs failing CI, from the one selector. */
export function failingTile(stats: Pick<RepoStats, 'ciFailed'>, statLabel?: string): { label: string; value: number; hint: string; to?: string } {
  return { label: statLabel ?? 'Fix PRs failing CI', value: ciFailingCount(stats), hint: COUNT_HINTS.failingCi, to: repoLinks.ciFailed }
}

export function RepoSnapshotStrip({ stats, statsFetchedAt, statsValidating, statLabels, readyToMerge = null }: Props) {
  const failing = failingTile(stats, statLabels?.ciFailed)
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
