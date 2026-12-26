/**
 * FILE: apps/admin/src/components/dlq/QueueWaiting.tsx
 * PURPOSE: What stopped, worst first: one row each with what happened and the one button that sends
 *          those reports on. The first button is the page's filled one. A healthy queue has no rows.
 */

import { Btn, ListRow, ListRows } from '../ui'
import { StatusGlyph } from '../signal/StatusGlyph'
import { scopedHref } from '../../lib/humanPageHints'
import type { QueueStats } from './QueueStatsTypes'
import { waitedLabel } from './types'

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** What makes up the stopped ones: "1 report never read, 2 failed jobs with tries left, 1 job waiting too long". */
function stoppedParts(s: Pick<QueueStats, 'strandedReports' | 'retryableFailed' | 'stalePending'>): string {
  return [
    s.strandedReports ? n(s.strandedReports, 'report not read yet', 'reports not read yet') : null,
    s.retryableFailed ? n(s.retryableFailed, 'failed job with tries left', 'failed jobs with tries left') : null,
    s.stalePending ? n(s.stalePending, 'job waiting over 15 minutes', 'jobs waiting over 15 minutes') : null,
  ].filter(Boolean).join(', ')
}

export function QueueWaiting({ stats, canEdit, retryListed, onSendOn, sendingOn, onStartAgain, startingAgain }: {
  stats: QueueStats
  canEdit: boolean
  /** The jobs of this state are the ones listed below: they are tried again from here. */
  retryListed?: { lane: 'dead_letter' | 'failed'; label: string; onRetry: () => void } | null
  onSendOn: () => void
  sendingOn: boolean
  onStartAgain: () => void
  startingAgain: boolean
}) {
  const gaveUp = stats.deadLetter > 0
  const failed = stats.failed > 0 && stats.topPriority === 'failed'
  const parked = stats.reportsQueued > 0
  const stopped = stats.recoverable > 0 || stats.topPriority === 'stalled'
  if (!gaveUp && !failed && !parked && !stopped) return null

  // One filled button on the page: the worst thing that can be sent on from here.
  const first = gaveUp ? 'gaveUp' : failed ? 'failed' : parked ? 'parked' : 'stopped'
  const variant = (row: string) => (row === first ? 'primary' : 'ghost')
  const jobs = (lane: 'dead_letter' | 'failed', row: string, words: string) =>
    canEdit && retryListed?.lane === lane ? (
      <Btn kind="run" size="sm" variant={variant(row)} onClick={retryListed.onRetry} data-testid="queue-retry-page">{retryListed.label}</Btn>
    ) : (
      <Btn kind="open" size="sm" variant={variant(row)} to={scopedHref(`/queue?status=${lane}`, stats.projectId)}>{words}</Btn>
    )

  return (
    <ListRows aria-label="What stopped">
      {gaveUp ? (
        <ListRow
          data-testid="queue-gave-up"
          mark={<StatusGlyph tone="danger" />}
          title={`${n(stats.deadLetter, 'job', 'jobs')} gave up after every try`}
          sub={<span className="whitespace-normal">{stats.deadLetter === 1 ? 'Its report has' : 'Their reports have'} no diagnosis yet. {retryListed?.lane === 'dead_letter' ? 'Fix the error below first' : 'Read why first'}, or {stats.deadLetter === 1 ? 'it fails' : 'they fail'} again.</span>}
          actions={jobs('dead_letter', 'gaveUp', 'See the jobs that gave up')}
        />
      ) : null}
      {failed ? (
        <ListRow
          data-testid="queue-failed"
          mark={<StatusGlyph tone="warn" />}
          title={`${n(stats.failed, 'job', 'jobs')} failed`}
          sub={<span className="whitespace-normal">Mushi Mushi tries each one again by itself. The last error says why.</span>}
          actions={jobs('failed', 'failed', 'See the jobs that failed')}
        />
      ) : null}
      {parked ? (
        <ListRow
          data-testid="queue-parked"
          mark={<StatusGlyph tone="warn" />}
          title={`${n(stats.reportsQueued, 'report is', 'reports are')} parked`}
          sub={<span className="whitespace-normal">The AI stopped answering, so they were set aside. Nothing is lost.</span>}
          actions={canEdit ? (
            <Btn kind="run" size="sm" variant={variant('parked')} onClick={onSendOn} loading={sendingOn}>
              Read {stats.reportsQueued === 1 ? 'it' : 'them'} now
            </Btn>
          ) : null}
        />
      ) : null}
      {stopped ? (
        <ListRow
          data-testid="queue-stopped"
          mark={<StatusGlyph tone="warn" />}
          title={stats.recoverable > 0 ? `${stats.recoverable} stopped on the way` : 'Reports may have stopped moving'}
          // An age in days reads at a glance; the server's own words said "34865m old" (console audit 2026-11-21).
          sub={<span className="whitespace-normal">{[stoppedParts(stats), stats.oldestPendingMinutes != null && stats.oldestPendingMinutes > 15 ? `the oldest has waited ${waitedLabel(stats.oldestPendingMinutes)}` : null].filter(Boolean).join('; ') || 'No report has been read for a while.'}</span>}
          actions={canEdit ? (
            <Btn kind="run" glyph="refresh" size="sm" variant={variant('stopped')} onClick={onStartAgain} loading={startingAgain} data-dav-anchor="dlq:act">
              Start {stats.recoverable === 1 ? 'it' : 'them'} again
            </Btn>
          ) : null}
        />
      ) : null}
    </ListRows>
  )
}
