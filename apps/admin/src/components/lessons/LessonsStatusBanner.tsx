/**
 * FILE: apps/admin/src/components/lessons/LessonsStatusBanner.tsx
 * PURPOSE: Lessons posture — no data, candidates ready, critical rules, healthy.
 */

import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import type { LessonsStats, LessonsTabId } from './LessonsStatsTypes'

interface Props {
  stats: LessonsStats
  onTab?: (tab: LessonsTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
  /** The viewer is a project owner or admin, so the waiting lessons wait for them. */
  canApprove?: boolean
}

/**
 * The waiting-lessons sentence; Home's Needs you uses the same one (server lessonsWaitingSentence).
 * @internal Exported for unit tests.
 */
export function lessonsWaitingTitle(n: number, canApprove: boolean): string {
  const them = n === 1 ? 'it' : 'them'
  const head = `${n} lesson${n === 1 ? ' is' : 's are'} waiting`
  return canApprove
    ? `${head} for your approval before agents can use ${them}.`
    : `${head} for an owner or admin to approve ${them} before agents can use ${them}.`
}

export function LessonsStatusBanner({ stats, onTab, onRefresh, refreshing, canApprove = false }: Props) {
  const copy = usePageCopy('/lessons')
  const actions = copy?.actionLabels ?? {}

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Pick a project first'}
        subtitle={
          'Mistake memory is per app — choose one in the header.'
        }
        action={
          <Btn kind="open" to="/onboarding" size="sm" variant="ghost">{actions.setup ?? 'Go to Setup'}</Btn>
        }
      />
    )
  }

  if (stats.topPriority === 'no_data') {
    return (
      <StatusBannerShell
        tone="info"
        title={'No lesson memory yet'}
        subtitle={stats.topPriorityLabel}
        action={
          <Btn kind="open" to="/reports" size="sm" variant="ghost">{actions.reports ?? 'Open Reports'}</Btn>
        }
      />
    )
  }

  // Clusters are forming but none qualifies yet: there is nothing to act on.
  if (stats.topPriority === 'no_lessons' && stats.readyToPromote === 0) {
    return (
      <StatusBannerShell
        tone="info"
        title={`${stats.candidateClusters} cluster${stats.candidateClusters === 1 ? '' : 's'} forming, nothing to promote yet`}
        subtitle="A pattern can become a lesson once 3 or more of its reports read alike (75% similar or more)."
      />
    )
  }

  if (stats.topPriority === 'candidates_ready' || stats.topPriority === 'no_lessons') {
    return (
      <StatusBannerShell
        tone="warn"
        title={
          stats.topPriority === 'candidates_ready'
            ? `${stats.readyToPromote} cluster${stats.readyToPromote === 1 ? '' : 's'} ready to promote`
            : `${stats.candidateClusters} cluster${stats.candidateClusters === 1 ? '' : 's'} forming`
        }
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.clusters ?? 'Review clusters'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('clusters')}>{actions.clusters ?? 'Review clusters'}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'lessons_waiting') {
    const n = stats.waitingApproval ?? 0
    return (
      <StatusBannerShell
        tone="warn"
        title={lessonsWaitingTitle(n, canApprove)}
        subtitle="Agents, the MCP tools and the lessons file see a lesson only after an owner or admin approves it. A model wrote it from bug reports."
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('lessons')}>Review lessons</Btn>
          ) : (
            <Btn kind="open" to="/lessons?tab=lessons" size="sm" variant="ghost">Review lessons</Btn>
          )
        }
      />
    )
  }

  if (stats.topPriority === 'critical_lessons') {
    return (
      <StatusBannerShell
        tone="danger"
        title={`${stats.criticalLessons} critical lesson${stats.criticalLessons === 1 ? '' : 's'}`}
        subtitle={stats.topPriorityLabel}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('lessons')}>{actions.lessons ?? 'Review lessons'}</Btn>
          ) : (
            <Btn kind="open" to="/lessons?tab=lessons" size="sm" variant="ghost">{actions.lessons ?? 'Review lessons'}</Btn>
          )
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={'Lesson memory active'}
      subtitle={stats.topPriorityLabel}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            {actions.refresh ?? 'Refresh'}
          </Btn>
        ) : stats.topPriorityTo ? (
          <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.query ?? 'Try query sim'}</Btn>
        ) : null
      }
    />
  )
}
