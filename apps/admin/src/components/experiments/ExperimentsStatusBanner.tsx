/**
 * FILE: apps/admin/src/components/experiments/ExperimentsStatusBanner.tsx
 * PURPOSE: A/B experiment posture — no data, drafts ready, running, winners, healthy.
 */

import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import type { ExperimentsStats, ExperimentsTabId } from './ExperimentsStatsTypes'

interface Props {
  stats: ExperimentsStats
  onTab?: (tab: ExperimentsTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
}

export function ExperimentsStatusBanner({ stats, onTab, onRefresh, refreshing }: Props) {
  const copy = usePageCopy('/experiments')
  const actions = copy?.actionLabels ?? {}

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Pick a project first'}
        subtitle={
          'A/B tests are per app — choose one in the header.'
        }
        action={
          <Btn kind="open" to="/onboarding" size="sm" variant="ghost">{actions.setup ?? 'Go to Setup'}</Btn>
        }
      />
    )
  }

  if (stats.topPriority === 'running') {
    return (
      <StatusBannerShell
        tone="info"
        title={
          `${stats.runningCount} experiment${stats.runningCount === 1 ? '' : 's'} live`
        }
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.monitor ?? 'Monitor runs'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('experiments')}>{actions.monitor ?? 'Monitor runs'}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'draft_ready') {
    return (
      <StatusBannerShell
        tone="info"
        title={`${stats.draftsReadyToLaunch} draft${stats.draftsReadyToLaunch === 1 ? '' : 's'} ready to launch`}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.drafts ?? 'Review drafts'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('experiments')}>{actions.drafts ?? 'Review drafts'}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'no_experiments') {
    return (
      <StatusBannerShell
        tone="info"
        title={'No experiments yet'}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.create ?? 'Create experiment'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('new')}>{actions.create ?? 'Create experiment'}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'winners_found') {
    return (
      <StatusBannerShell
        tone="ok"
        title={`${stats.winnersFound} winner${stats.winnersFound === 1 ? '' : 's'} declared`}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.winners ?? 'Review winners'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('experiments')}>{actions.winners ?? 'Review winners'}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'draft_incomplete') {
    return (
      <StatusBannerShell
        tone="warn"
        title="Draft experiments need variants"
        subtitle={stats.topPriorityLabel}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('experiments')}>{actions.finish ?? 'Finish setup'}</Btn>
          ) : null
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={'Experiment library idle'}
      subtitle={stats.topPriorityLabel}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            {actions.refresh ?? 'Refresh'}
          </Btn>
        ) : stats.topPriorityTo ? (
          <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.monitor ?? 'View experiments'}</Btn>
        ) : null
      }
    />
  )
}
