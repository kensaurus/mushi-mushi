/**
 * FILE: SeatMarks.tsx
 * PURPOSE: The seats of the team, one mark each, over the list of people: taken, held by an open
 *          invite, free. Only on a plan with a number of seats, and only once they were counted.
 */

import { bugsPerMark } from '../../lib/bugPile'
import { pluralizeWithCount } from '../../lib/format'
import { StatusGlyph } from '../signal/StatusGlyph'
import type { MembersStats } from './types'

type Seat = 'taken' | 'invited' | 'free'

/** Marks of one kind that fit on two lines of a phone. */
const ROOM = 40

const FIGURE = 'M8 1.8a3.1 3.1 0 1 1 0 6.2 3.1 3.1 0 0 1 0-6.2zM2.2 14.2c0-3 2.6-4.9 5.8-4.9s5.8 1.9 5.8 4.9z'

/** Filled is somebody, an outline waits for somebody, dashes are nobody: never told by colour alone. */
function SeatMark({ seat }: { seat: Seat }) {
  const look = {
    taken: { className: 'text-fg', fill: 'currentColor' },
    invited: { className: 'text-fg', fill: 'none', strokeWidth: 1.4 },
    free: { className: 'text-fg-muted', fill: 'none', strokeWidth: 1.2, strokeDasharray: '1.6 1.8' },
  }[seat]
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" stroke="currentColor" strokeWidth={0} data-seat={seat} {...look}>
      <path d={FIGURE} />
    </svg>
  )
}

export function SeatMarks({ stats }: { stats: MembersStats | null }) {
  if (!stats || stats.seatLimit === null) return null
  const { memberCount: taken, pendingInvites: invited, seatLimit } = stats
  const over = taken + invited - seatLimit
  const groups: Array<{ seat: Seat; count: number; words: string }> = [
    { seat: 'taken', count: taken, words: pluralizeWithCount(taken, 'person', 'people') },
    { seat: 'invited', count: invited, words: `${invited} invited` },
    { seat: 'free', count: Math.max(0, -over), words: pluralizeWithCount(Math.max(0, -over), 'free seat') },
  ]
  const unit = bugsPerMark(groups.map((g) => ({ groups: [g.count], room: ROOM })))
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pb-3 text-sm text-fg-secondary" data-testid="seat-marks">
      {groups.filter((g) => g.count > 0).map((g) => (
        <span key={g.seat} className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex flex-wrap gap-1">
            {Array.from({ length: Math.ceil(g.count / unit) }, (_, i) => <SeatMark key={i} seat={g.seat} />)}
          </span>
          <span className="tabular-nums">{g.words}</span>
        </span>
      ))}
      {over > 0 ? (
        <span className="inline-flex items-center gap-1.5 font-medium text-danger-foreground">
          <StatusGlyph tone="danger" />
          {over} more than the plan’s {pluralizeWithCount(seatLimit, 'seat')}
        </span>
      ) : null}
      {unit > 1 ? <span>One mark is up to {unit} seats.</span> : null}
    </div>
  )
}
