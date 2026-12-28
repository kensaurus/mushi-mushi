/**
 * FILE: apps/admin/src/components/fixes/QueueState.tsx
 * PURPOSE: Where a fix in the queue is, for its row: the picture and the word every list of bugs has (ADR 0169),
 *          with the queue's own words where they say more ("Question", "Maybe fixed").
 */

import { queueLook, type FixQueueRow } from '../../lib/fixQueue'
import { StateMark } from '../bug/StateMark'

export function QueueState({ row, className = '' }: { row: Pick<FixQueueRow, 'bug_state' | 'severity'>; className?: string }) {
  const { place, word, mine } = queueLook(row)
  return (
    <span className={`flex min-w-0 items-center gap-2 text-sm whitespace-nowrap text-fg ${mine ? 'font-bold' : 'font-medium'} ${className}`} data-testid="queue-state" data-place={place} title={word}>
      <StateMark place={place} severity={row.severity ?? null} />
      <span className="truncate">{word}</span>
    </span>
  )
}
