/**
 * FILE: apps/admin/src/components/dlq/QueueItemCard.tsx
 * PURPOSE: One job of the queue as a row: its state sign, the report it reads, step and tries, the
 *          last error in words, and one button that tries it again.
 */

import { Link } from 'react-router-dom'
import { Btn, ListRow, RelativeTime } from '../ui'
import { StatusMark } from '../signal/StatusMark'
import { JOB_SIGN, queueStageLabel, queueStatusLabel, readableQueueError, waitedLabel, type QueueItem } from './types'

interface Props {
  item: QueueItem
  retrying: boolean
  /** False hides Retry: completed and still-active jobs are not retried. */
  canRetry: boolean
  onRetry: () => void
}

const WAITING_STATUSES = new Set(['pending', 'running'])

export function QueueItemCard({ item, retrying, canRetry, onRetry }: Props) {
  const waitingMs =
    WAITING_STATUSES.has(item.status) && item.created_at
      ? Date.now() - new Date(item.created_at).getTime()
      : null
  // "Waiting 579h 57m" read as a clock, not an age (console audit 2026-11-21).
  const waiting = waitingMs !== null && waitingMs > 0 ? waitedLabel(waitingMs / 60_000) : null
  const error = item.last_error ? readableQueueError(item.last_error) : null
  return (
    <ListRow
      mark={<StatusMark status={JOB_SIGN[item.status] ?? 'idle'} size={14} />}
      title={
        <Link to={`/reports/${item.report_id}`} className="underline decoration-edge underline-offset-2 hover:decoration-fg">
          {item.reports?.description?.slice(0, 150) ?? `Report ${item.report_id.slice(0, 8)}`}
        </Link>
      }
      sub={
        <>
          <span className="block whitespace-normal">
            {queueStageLabel(item.stage)} · {queueStatusLabel(item.status)} · {item.attempts} of {item.max_attempts} tries ·{' '}
            {waiting ? `Waiting ${waiting}` : <>{item.completed_at ? 'last try ' : 'came in '}<RelativeTime value={item.completed_at ?? item.created_at} /></>}
          </span>
          {error ? <span className="block whitespace-normal text-fg" data-testid="queue-item-error">{error.text}</span> : null}
        </>
      }
      detail={error?.detail ? <pre className="max-h-32 overflow-auto font-mono text-xs whitespace-pre-wrap">{error.detail}</pre> : undefined}
      toggleLabel="The error as it was stored"
      actions={
        canRetry ? (
          <Btn
            kind="run"
            glyph="refresh"
            variant="ghost"
            size="sm"
            onClick={onRetry}
            disabled={retrying}
            loading={retrying}
            title="Run this job again from the start. Mushi Mushi diagnoses the report again."
          >
            Try again
          </Btn>
        ) : null
      }
    />
  )
}
