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
  plainBanner?: boolean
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

export function LessonsStatusBanner({ stats, onTab, onRefresh, refreshing, plainBanner = false, canApprove = false }: Props) {
  const copy = usePageCopy('/lessons')
  const actions = copy?.actionLabels ?? {}
  const projectLabel = stats.projectName ?? 'workspace'

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={plainBanner ? 'Pick a project first' : 'No project selected'}
        subtitle={
          plainBanner
            ? 'Mistake memory is per app — choose one in the header.'
            : 'Pick a project to view mistake clusters and promoted lessons.'
        }
        action={
          <Btn to="/onboarding" size="sm" variant="ghost">{actions.setup ?? 'Go to Setup'}</Btn>
        }
      />
    )
  }

  if (stats.topPriority === 'no_data') {
    return (
      <StatusBannerShell
        tone="info"
        title={plainBanner ? 'No lesson memory yet' : `No lesson memory on ${projectLabel}`}
        subtitle={stats.topPriorityLabel}
        action={
          <Btn to="/reports" size="sm" variant="ghost">{actions.reports ?? 'Open Reports'}</Btn>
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
            <Btn to={stats.topPriorityTo} size="sm" variant="ghost">{actions.clusters ?? 'Review clusters'}</Btn>
          ) : onTab ? (
            <Btn size="sm" variant="ghost" onClick={() => onTab('clusters')}>{actions.clusters ?? 'Review clusters'}</Btn>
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
            <Btn size="sm" variant="ghost" onClick={() => onTab('lessons')}>Review lessons</Btn>
          ) : (
            <Btn to="/lessons?tab=lessons" size="sm" variant="ghost">Review lessons</Btn>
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
            <Btn size="sm" variant="ghost" onClick={() => onTab('lessons')}>{actions.lessons ?? 'Review lessons'}</Btn>
          ) : (
            <Btn to="/lessons?tab=lessons" size="sm" variant="ghost">{actions.lessons ?? 'Review lessons'}</Btn>
          )
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={plainBanner ? 'Lesson memory active' : `Lesson memory active on ${projectLabel}`}
      subtitle={stats.topPriorityLabel}
      action={
        onRefresh ? (
          <Btn size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            {actions.refresh ?? 'Refresh'}
          </Btn>
        ) : stats.topPriorityTo ? (
          <Btn to={stats.topPriorityTo} size="sm" variant="ghost">{actions.query ?? 'Try query sim'}</Btn>
        ) : null
      }
    />
  )
}
