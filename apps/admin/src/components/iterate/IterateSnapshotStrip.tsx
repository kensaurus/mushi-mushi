/**
 * FILE: IterateSnapshotStrip.tsx
 * PURPOSE: The one line above the runs: what they have come to, and the next step. A queued run waits for a
 *          person, so it has the filled button; else a new run has. With no runs it is the page's first step.
 */

import { Btn, PageStatus } from '../ui'
import { NoAppState } from '../NoAppState'
import type { IterateStats } from './IterateStatsTypes'
import { pluralizeWithCount } from '../../lib/format'

interface Props {
  stats: IterateStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  /** False for a viewer, who cannot start a run. */
  mayStart?: boolean
  /** On New Run the form has the button. */
  withAction?: boolean
  busy?: boolean
  /** Starts the run that has waited longest; null when no queued run is on this page of the list. */
  onTriggerNext: (() => void) | null
  onNewRun: () => void
}

function iterateSentence(stats: IterateStats): string {
  const detail: string[] = []
  if (stats.queued > 0) detail.push(`${stats.queued} waiting for Trigger`)
  if (stats.running > 0) detail.push(`${stats.running} running`)
  if (stats.succeeded > 0) detail.push(`${stats.succeeded} reached the target`)
  if (stats.failed > 0) detail.push(`${stats.failed} failed`)
  // "typical score" (median, out of 10), as Screens and the Timeline say it; never a mean in percent.
  if (stats.typicalScore != null) detail.push(`typical score ${stats.typicalScore}/10`)
  return `${pluralizeWithCount(stats.total, 'improvement run')}${detail.length ? `: ${detail.join(', ')}` : ''}.`
}

export function IterateSnapshotStrip({ stats, statsFetchedAt, statsValidating, mayStart = true, withAction = true, busy, onTriggerNext, onNewRun }: Props) {
  if (!stats.hasAnyProject) return <NoAppState layout="banner" fallback="none" purpose="run page improvements on it" />
  return (
    <PageStatus
      ariaLabel="Improvement runs status"
      tone={stats.topPriority === 'last_failed' ? 'danger' : stats.queued > 0 ? 'warn' : stats.running > 0 ? 'info' : 'ok'}
      sentence={iterateSentence(stats)}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      // Only so the first step below knows that nothing has run; the sentence says the numbers.
      metrics={stats.total === 0 ? [{ label: 'Runs', value: 0 }] : []}
      action={!mayStart || !withAction ? undefined : onTriggerNext ? (
        <Btn kind="run" variant="primary" onClick={onTriggerNext} disabled={busy} loading={busy} data-testid="iterate-first-action">
          {stats.queued > 1 ? 'Trigger the oldest' : 'Trigger it'}
        </Btn>
      ) : (
        <Btn kind="open" variant="primary" onClick={onNewRun} data-testid="iterate-first-action">Start a run</Btn>
      )}
      empty={mayStart ? {
        title: 'No improvement runs yet',
        sentence: 'Give Mushi Mushi one page of your app: an AI drafts a change and a second AI critiques it until it passes.',
        action: { label: 'Start a run', to: '/iterate?tab=new' },
      } : undefined}
    />
  )
}
