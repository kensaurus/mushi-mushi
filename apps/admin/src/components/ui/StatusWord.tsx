/**
 * FILE: apps/admin/src/components/ui/StatusWord.tsx
 * PURPOSE: A check's, a verdict's or a stage's state as the signal kit's mark
 *          and one of the four shared words (lib/statusWords.ts): OK, Needs
 *          you, Not checked, Running. The reason goes after it, in the row.
 *
 *   <StatusWord state="needs_you" />   ◷ Needs you
 *   <StatusWord state="blocks" />      ✕ Needs you (red)
 *   <StatusWord state="not_checked" /> ○ Not checked
 */

import { StatusPill } from '../signal/StatusMark'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT, type StatusWordState } from '../../lib/statusWords'

export function StatusWord({ state, title, className = '' }: { state: StatusWordState; title?: string; className?: string }) {
  return (
    <span data-status-word={state} className={`inline-flex ${className}`}>
      <StatusPill status={STATUS_WORD_MARK[state]} label={STATUS_WORD_TEXT[state]} title={title} />
    </span>
  )
}
