/**
 * FILE: apps/admin/src/components/repo/RepoStatusBanner.tsx
 * PURPOSE: Repo / branch pipeline posture — no repo, CI failing, stuck, healthy.
 *          The failing number is lib/ciFailingCount.ts (ADR 0131 N4).
 */

import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import { failingCiTitle } from '../../lib/countDefinitions'
import { ciFailingCount } from '../../lib/ciFailingCount'
import type { RepoStats, RepoTabId } from './RepoStatsTypes'

interface Props {
  stats: RepoStats
  onTab?: (tab: RepoTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
}

export function RepoStatusBanner({
  stats,
  onTab,
  onRefresh,
  refreshing,
}: Props) {
  const copy = usePageCopy('/repo')
  const actions = copy?.actionLabels ?? {}

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Create a project first'}
        subtitle={
          'Connect GitHub after setup so auto-fix branches appear here.'
        }
        action={
          <Btn kind="open" to="/onboarding" size="sm" variant="ghost">{actions.setup ?? 'Go to Setup'}</Btn>
        }
      />
    )
  }

  if (stats.topPriority === 'no_repo') {
    return (
      <StatusBannerShell
        tone="brand"
        title={'Connect your GitHub repo'}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.connect ?? 'Connect repo'}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'no_github_app') {
    return (
      <StatusBannerShell
        tone="warn"
        title={'Connect GitHub'}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.install ?? 'Connect GitHub'}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'stuck') {
    return (
      <StatusBannerShell
        tone="danger"
        title={
          `${stats.failedToOpen} fix${stats.failedToOpen === 1 ? '' : 'es'} stuck without a PR`
        }
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.stuck ?? 'Review stuck'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('branches')}>
              {actions.stuck ?? 'Review stuck'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'ci_failing') {
    return (
      <StatusBannerShell
        tone="warn"
        title={failingCiTitle(ciFailingCount(stats))}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.ci ?? 'Open failing CI'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('branches')}>
              {actions.ci ?? 'Open failing CI'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'waiting') {
    // PRs are open and waiting for review: say so, and open them (QA 99 —
    // the title used to read "No fix branches yet" next to "3 PRs open").
    return (
      <StatusBannerShell
        tone="brand"
        title={`${stats.prOpen} fix PR${stats.prOpen === 1 ? '' : 's'} waiting for review`}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Review open PRs</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('branches')}>Review open PRs</Btn>
          ) : null
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={'Repo looks healthy'}
      subtitle={stats.topPriorityLabel}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            {actions.refresh ?? 'Refresh'}
          </Btn>
        ) : stats.topPriorityTo ? (
          <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.branches ?? 'View branches'}</Btn>
        ) : onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('branches')}>
            {actions.branches ?? 'View branches'}
          </Btn>
        ) : null
      }
    />
  )
}
