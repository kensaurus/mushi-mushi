/**
 * FILE: apps/admin/src/components/releases/ReleasesStatusBanner.tsx
 * PURPOSE: Release pipeline posture — drafts pending, no fixes, empty, healthy history.
 */

import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import type { ReleasesStats, ReleasesTabId } from './ReleasesStatsTypes'

interface Props {
  stats: ReleasesStats
  onTab?: (tab: ReleasesTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
}

export function ReleasesStatusBanner({
  stats,
  onTab,
  onRefresh,
  refreshing,
}: Props) {
  const copy = usePageCopy('/releases')
  const actions = copy?.actionLabels ?? {}

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Create a project first'}
        subtitle={
          'Pick an app before drafting changelogs or crediting reporters.'
        }
        action={
          <Link to="/onboarding">
            <Btn kind="open" size="sm" variant="ghost">{actions.setup ?? 'Go to Setup'}</Btn>
          </Link>
        }
      />
    )
  }

  if (stats.topPriority === 'drafts_pending') {
    return (
      <StatusBannerShell
        tone="warn"
        title={
          `${stats.draftCount} release draft${stats.draftCount === 1 ? '' : 's'} ready to publish`
        }
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Link to={stats.topPriorityTo}>
              <Btn kind="open" size="sm" variant="ghost">{actions.drafts ?? 'Review drafts'}</Btn>
            </Link>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('drafts')}>
              {actions.drafts ?? 'Review drafts'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'ready_to_draft') {
    return (
      <StatusBannerShell
        tone="info"
        title={
          `${stats.fixedReportsCount} fixed bug${stats.fixedReportsCount === 1 ? '' : 's'} ready to ship`
        }
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Link to={stats.topPriorityTo}>
              <Btn kind="open" size="sm" variant="ghost">{actions.draft ?? 'Generate draft'}</Btn>
            </Link>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('draft')}>
              {actions.draft ?? 'Generate draft'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'no_releases') {
    return (
      <StatusBannerShell
        tone="info"
        title={'No releases yet'}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Link to={stats.topPriorityTo}>
              <Btn kind="open" size="sm" variant="ghost">{actions.draft ?? 'Generate draft'}</Btn>
            </Link>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('draft')}>
              {actions.draft ?? 'Generate draft'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'no_fixes') {
    return (
      <StatusBannerShell
        tone="info"
        title={'No fixed bugs to draft from'}
        subtitle={stats.topPriorityLabel}
        action={
          <Link to="/reports?status=fixed">
            <Btn kind="open" size="sm" variant="ghost">{actions.reports ?? 'View fixed reports'}</Btn>
          </Link>
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={
        `${stats.publishedCount} release${stats.publishedCount === 1 ? '' : 's'} shipped`
      }
      subtitle={stats.topPriorityLabel}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            {actions.refresh ?? 'Refresh'}
          </Btn>
        ) : stats.topPriorityTo ? (
          <Link to={stats.topPriorityTo}>
            <Btn kind="open" size="sm" variant="ghost">{actions.published ?? 'View published'}</Btn>
          </Link>
        ) : onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('published')}>
            {actions.published ?? 'View published'}
          </Btn>
        ) : null
      }
    />
  )
}
