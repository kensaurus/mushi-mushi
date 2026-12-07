/**
 * FILE: apps/admin/src/components/intelligence/IntelligenceStatusBanner.tsx
 * PURPOSE: Weekly digest posture — locked, running, failed, stale, findings, healthy.
 */

import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import { formatDigestWeek } from '../../lib/intelligenceView'
import type { IntelligenceStats, IntelligenceTabId } from './IntelligenceStatsTypes'

interface Props {
  stats: IntelligenceStats
  onTab?: (tab: IntelligenceTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
  onGenerate?: () => void
  generating?: boolean
}

export function IntelligenceStatusBanner({
  stats,
  onTab,
  onRefresh,
  refreshing,
  onGenerate,
  generating,
}: Props) {
  const copy = usePageCopy('/intelligence')
  const actions = copy?.actionLabels ?? {}

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Pick a project first'}
        subtitle={
          'Weekly summaries are per app — choose one in the header.'
        }
        action={
          <Btn kind="open" to="/onboarding" size="sm" variant="ghost">{actions.setup ?? 'Go to Setup'}</Btn>
        }
      />
    )
  }

  if (stats.topPriority === 'feature_locked') {
    return (
      <StatusBannerShell
        tone="warn"
        title={'Weekly summaries need a paid plan'}
        subtitle={stats.topPriorityLabel}
        action={
          <Btn kind="open" to="/billing" size="sm" variant="ghost">{actions.upgrade ?? 'Upgrade plan'}</Btn>
        }
      />
    )
  }

  if (stats.topPriority === 'job_running') {
    return (
      <StatusBannerShell
        tone="brand"
        pulseDot
        title={'Generating your weekly summary…'}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.pipeline ?? 'View pipeline'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('pipeline')}>{actions.pipeline ?? 'View pipeline'}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'job_failed') {
    return (
      <StatusBannerShell
        tone="danger"
        title={'Last summary failed to generate'}
        subtitle={
          <span className="truncate max-w-prose" title={stats.lastJobError ?? undefined}>
            {stats.topPriorityLabel}
          </span>
        }
        action={
          <div className="flex flex-wrap gap-2">
            {onGenerate ? (
              <Btn kind="run" glyph="refresh" size="sm" variant="primary" onClick={onGenerate} loading={generating} disabled={generating}>
                {actions.retry ?? 'Retry generation'}
              </Btn>
            ) : null}
            <Btn kind="open" to="/settings?tab=byok" size="sm" variant="ghost">{actions.settings ?? 'Check LLM keys'}</Btn>
          </div>
        }
      />
    )
  }

  if (stats.topPriority === 'no_reports') {
    return (
      <StatusBannerShell
        tone="brand"
        title={'No weekly summaries yet'}
        subtitle={stats.topPriorityLabel}
        action={
          onGenerate ? (
            <Btn kind="run" size="sm" variant="primary" onClick={onGenerate} loading={generating} disabled={generating}>
              {actions.generate ?? 'Generate this week'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'stale_digest') {
    const staleWeek = formatDigestWeek(stats.latestWeekStart)
    return (
      <StatusBannerShell
        tone="warn"
        // One amber line: the age and the week it covers. The subtitle
        // ("Last digest was 9 days ago — …") and the snapshot card under it
        // said the same thing twice more (round-3 sweep 2026-11-19).
        title={`${'Summary'} is ${stats.daysSinceLastDigest} days old${staleWeek ? ` · week of ${staleWeek}` : ''}`}
        action={
          onGenerate ? (
            <Btn kind="run" size="sm" variant="ghost" onClick={onGenerate} loading={generating} disabled={generating}>
              {actions.generate ?? 'Generate fresh digest'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'pending_findings') {
    return (
      <StatusBannerShell
        tone="warn"
        title={
          `${stats.pendingFindings} upgrade suggestion${stats.pendingFindings === 1 ? '' : 's'} to review`
        }
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.triage ?? 'Triage findings'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('pipeline')}>{actions.triage ?? 'Triage findings'}</Btn>
          ) : null
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={'Weekly summaries are up to date'}
      subtitle={stats.topPriorityLabel}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            {actions.refresh ?? 'Refresh'}
          </Btn>
        ) : stats.topPriorityTo ? (
          <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.reports ?? 'View reports'}</Btn>
        ) : null
      }
    />
  )
}
