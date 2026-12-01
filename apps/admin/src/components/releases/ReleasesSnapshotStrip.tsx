/**
 * FILE: ReleasesSnapshotStrip.tsx
 * PURPOSE: Releases status: what shipped, what is drafted, and which fixed
 *          reports have not been in release notes yet (PageStatus, P1). With
 *          nothing at all it is the page's one first step (P3).
 */

import { FIXED_NAMES } from '../../lib/numberNames'
import { PageStatus } from '../ui'
import type { ReleasesStats } from './ReleasesStatsTypes'
import { pluralizeWithCount } from '../../lib/format'
import { releasesLinks } from '../../lib/statCardLinks'

interface Props {
  stats: ReleasesStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  statLabels?: Record<string, string>
  /** Opens the draft form: the first step on a project with no releases. */
  onDraft?: () => void
}

/**
 * Every number is zero, so the status block becomes the page's one first step with its own
 * "Draft release notes" button. The header's "+ Draft" and the Drafts tab's empty state then
 * step aside: one empty state, one action (fresh-eyes sweep 2026-11-18).
 */
export function releasesFirstStep(stats: Pick<ReleasesStats, 'publishedCount' | 'draftCount' | 'fixedReportsCount'>): boolean {
  return stats.publishedCount === 0 && stats.draftCount === 0 && stats.fixedReportsCount === 0
}

function releasesSentence(stats: ReleasesStats): string {
  if (stats.totalReleases === 0) {
    return stats.fixedReportsCount > 0
      ? `No releases yet; ${pluralizeWithCount(stats.fixedReportsCount, 'fixed report')} can go into your first release notes.`
      : 'No releases yet.'
  }
  const published = `${pluralizeWithCount(stats.publishedCount, 'release')} published`
  const drafts = stats.draftCount > 0 ? `, ${pluralizeWithCount(stats.draftCount, 'draft')} waiting` : ''
  const told = stats.creditsPending > 0 ? `; ${pluralizeWithCount(stats.creditsPending, 'reporter')} not told yet` : ''
  const unshipped =
    stats.topPriority === 'ready_to_draft' && stats.fixedReportsCount > 0
      ? // The count is all time, so it is not the number missing from release notes (live walk 2026-12-01).
        '; some fixed bugs are not in release notes yet'
      : ''
  return `${published}${drafts}${told}${unshipped}.`
}

/**
 * The app's version as Home shows it (server seen-version.ts) leads the
 * sentence: the list below is release notes typed by hand, which said
 * "v1.2.3, 7 months ago" while Home said 1.117.0 (live walk 2026-12-01).
 * @internal Exported for unit tests only.
 */
export function withSeenVersion(sentence: string, stats: Pick<ReleasesStats, 'appVersionSeen'>): string {
  const v = stats.appVersionSeen?.version
  return v ? `Your app is at ${v}. ${sentence}` : sentence
}

export function ReleasesSnapshotStrip({ stats, statsFetchedAt, statsValidating, statLabels, onDraft }: Props) {
  return (
    <PageStatus
      ariaLabel="Releases status"
      tone={stats.draftCount > 0 || stats.creditsPending > 0 ? 'warn' : stats.publishedCount > 0 ? 'ok' : 'neutral'}
      sentence={withSeenVersion(releasesSentence(stats), stats)}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      metrics={[
        {
          label: statLabels?.published ?? 'Published',
          value: stats.publishedCount,
          hint: 'Release notes your reporters and users can read.',
          to: releasesLinks.published,
        },
        {
          label: statLabels?.drafts ?? 'Drafts',
          value: stats.draftCount,
          tone: stats.draftCount > 0 ? 'warn' : 'neutral',
          hint: 'Release notes written from merged fixes, waiting for you to publish.',
          to: releasesLinks.drafts,
        },
        {
          label: statLabels?.fixedReports ?? FIXED_NAMES.markedAllTime,
          value: stats.fixedReportsCount,
          hint: 'Bugs marked fixed, any time and however they were fixed: the Fixed tab on Bugs. A release credits the people who reported them.',
          to: releasesLinks.fixedReports,
        },
      ]}
      empty={{
        title: 'No releases yet',
        sentence: 'Once a fix merges, Mushi Mushi drafts release notes from it and credits the people who reported the bug.',
        action: onDraft ? { label: 'Draft release notes', onClick: onDraft } : { label: 'Draft release notes', to: '/releases?tab=draft' },
      }}
    />
  )
}
