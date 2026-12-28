/**
 * FILE: apps/admin/src/components/bug/BugState.tsx
 * PURPOSE: Where a bug is, for a row: the picture and its word (lib/bugLook). The word is bold where the next
 *          move is yours. In a narrow list the picture stays and the word goes to screen readers.
 */

import { bugLook, type BugLookInput } from '../../lib/bugLook'
import { StateMark } from './StateMark'

export function BugStateWord({ row, className = '' }: { row: BugLookInput & { severity: string | null }; className?: string }) {
  const { place, word, mine } = bugLook(row)
  return (
    <span className={`flex min-w-0 items-center gap-2 text-sm whitespace-nowrap ${mine ? 'font-bold text-fg' : 'font-medium text-fg-secondary'} ${className}`} data-testid="bug-state-word" data-mine={mine || undefined} title={word}>
      <StateMark place={place} severity={row.severity} />
      <span data-word="" className="truncate">{word}</span>
    </span>
  )
}
