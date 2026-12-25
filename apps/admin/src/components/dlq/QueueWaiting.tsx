/**
 * FILE: apps/admin/src/components/dlq/QueueWaiting.tsx
 * PURPOSE: Reports that wait outside the job list, each with what happened to them and the one
 *          button that sends them on. The two buttons were "Flush queued" and "Recover stranded" in
 *          the page's head, where nothing said what they do (review 2026-12-23).
 */

import { Btn, ListRow, ListRows } from '../ui'
import { StatusGlyph } from '../signal/StatusGlyph'
import type { QueueStats } from './QueueStatsTypes'

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** What makes up the stopped ones: "1 report never read, 2 failed jobs with tries left, 1 job waiting too long". */
function stoppedParts(s: Pick<QueueStats, 'strandedReports' | 'retryableFailed' | 'stalePending'>): string {
  return [
    s.strandedReports ? n(s.strandedReports, 'report not read yet', 'reports not read yet') : null,
    s.retryableFailed ? n(s.retryableFailed, 'failed job with tries left', 'failed jobs with tries left') : null,
    s.stalePending ? n(s.stalePending, 'job waiting over 15 minutes', 'jobs waiting over 15 minutes') : null,
  ].filter(Boolean).join(', ')
}

export function QueueWaiting({ stats, canEdit, onSendOn, sendingOn, onStartAgain, startingAgain }: {
  stats: QueueStats
  canEdit: boolean
  onSendOn: () => void
  sendingOn: boolean
  onStartAgain: () => void
  startingAgain: boolean
}) {
  // The banner on top already has this button when the wait itself is the page's one message.
  const parked = stats.reportsQueued > 0 && stats.topPriority !== 'circuit_breaker'
  const stopped = stats.recoverable > 0 && stats.topPriority !== 'stalled'
  if (!parked && !stopped) return null
  return (
    <ListRows aria-label="Reports that wait" className="layout-section">
      {parked ? (
        <ListRow
          data-testid="queue-parked"
          mark={<StatusGlyph tone="warn" />}
          title={`${n(stats.reportsQueued, 'report is', 'reports are')} parked`}
          sub={<span className="whitespace-normal">The AI stopped answering, so they were set aside. Nothing is lost.</span>}
          actions={canEdit ? (
            <Btn kind="run" size="sm" variant="ghost" onClick={onSendOn} loading={sendingOn}>
              Read {stats.reportsQueued === 1 ? 'it' : 'them'} now
            </Btn>
          ) : null}
        />
      ) : null}
      {stopped ? (
        <ListRow
          data-testid="queue-stopped"
          mark={<StatusGlyph tone="warn" />}
          title={`${stats.recoverable} stopped on the way`}
          sub={<span className="whitespace-normal">{stoppedParts(stats)}</span>}
          actions={canEdit ? (
            <Btn kind="run" glyph="refresh" size="sm" variant="ghost" onClick={onStartAgain} loading={startingAgain} data-dav-anchor="dlq:act">
              Start {stats.recoverable === 1 ? 'it' : 'them'} again
            </Btn>
          ) : null}
        />
      ) : null}
    </ListRows>
  )
}
