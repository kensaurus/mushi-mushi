/**
 * FILE: apps/admin/src/components/fixes/BugStateBadge.tsx
 * PURPOSE: Where a bug's fix stands, as a sign and its word, the same on Fixes and on Bugs. Each state
 *          that good news shares ("Ready to review", "Merged", "Live") has its own shape and colour, so
 *          the three are told apart before the word is read. "Drafting" moves while an agent writes;
 *          with reduced motion the mark stands still (styles/components.css).
 */

import { Badge } from '../ui'
import { Sign } from '../signal/Sign'
import { StatusMark } from '../signal/StatusMark'
import { BUG_STATE_TONE, type BugState } from '../../lib/bugState'
import { chipToneKeyOf } from '../../lib/chipTone'

type BugStateName = BugState['state']

const STATE_SIGN: Partial<Record<BugStateName, string>> = {
  ready_to_review: '◉',
  merged: '⑂',
  live: '✓',
  closed: '○',
}

/** The sign alone; undefined where the badge's own dot (▲ failed, ◆ needs you) already says it. */
function stateSign(state: BugStateName) {
  if (state === 'drafting') return <StatusMark status="running" size={10} />
  const char = STATE_SIGN[state]
  return char ? <Sign char={char} textless className="size-3!" /> : undefined
}

export function BugStateBadge({ state, label, className = '', 'data-testid': testId }: { state: BugStateName; label: string; className?: string; 'data-testid'?: string }) {
  return (
    <Badge tone={chipToneKeyOf(BUG_STATE_TONE[state] ?? BUG_STATE_TONE.new)} dot icon={stateSign(state)} className={className} data-testid={testId}>
      {label}
    </Badge>
  )
}
