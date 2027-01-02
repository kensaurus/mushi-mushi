/**
 * FILE: apps/admin/src/components/ground/BugGround.tsx
 * PURPOSE: The head of one bug (ADR 0168, 0169): how bad it is and who sent it, its whole title, and where it is
 *          on its way. The five steps are written on the soil under their places; the step it is at says in words
 *          what the picture shows. The words come from lib/bugLook, the same as in the bug's row.
 */

import type { ReactNode } from 'react'
import { bugLook, type BugLook, type BugLookInput, type BugPlace } from '../../lib/bugLook'
import { wayOfBug, type BugState } from '../../lib/bugState'
import { WAY_STEPS, type WayStep } from '../../lib/bugWay'
import { FIX_PLACES } from '../../lib/groundShape'
import type { ProvenanceFields } from '../../lib/reportProvenance'
import { reportSourceKind, showsSeverity, type ReportSourceInput } from '../../lib/reportSourceKind'
import { SeverityBlock } from '../bug/SeverityBlock'
import { SourceName } from '../bug/SourceName'
import { WAY_WORDS, wayHeldInWords, wayInWords } from '../../lib/wayWords'
import { VitalText } from '../signal/VitalText'
import { RelativeTime } from '../ui'
import { bugScene } from './bugScene'
import { GroundBand } from './GroundBand'

type Way = NonNullable<ReturnType<typeof wayOfBug>>

/** `fixing` has none: the server says it also of a bug marked by hand, where no fix is being written. */
const HELD: Partial<Record<BugPlace, string>> = {
  no_cause: 'Cause not found yet',
  weak: 'Only a weak clue so far',
  likely: 'Likely cause found',
  check: 'Found by a check',
  failed: 'The fix failed',
  review: 'Written, waits for your review',
  merged: 'Merged',
  live: 'Not confirmed yet',
}

/** What the picture shows at the bug's step, in words. */
function heldWords(place: BugPlace, way: Way): string | null {
  const now = place === 'you' ? (way.step === 'fixing' ? 'Stopped, waits for you' : 'Waits for you') : HELD[place] ?? null
  return way.back ? ['It came back', now].filter(Boolean).join('. ') : now
}

export type GroundBug = BugLookInput & ProvenanceFields & Omit<ReportSourceInput, 'source'> & { severity: string | null; bug_state?: BugState | null; reporter_kind?: string | null }

export function BugGround({ id, bug, look, sourceRead = true, title, heading, when, badges, corner, className, children }: {
  /** The page it stands on: the entrance is remembered under it. */
  id: string
  bug: GroundBug
  /** The words of the list it stands beside, where they say more (the fix queue: "Question"). */
  look?: BugLook
  /** False until it is known who sent it. */
  sourceRead?: boolean
  title: string
  /** The bug's own page draws the title itself (its rank, its tracker id). */
  heading?: ReactNode
  /** When it reached each step (ISO); a step without a time shows none. */
  when?: Partial<Record<WayStep, string | null | undefined>>
  /** Beside the source: "New reply". */
  badges?: ReactNode
  /** At the far end of the first line, away from the next step: the bug's menu. */
  corner?: ReactNode
  className?: string
  children?: ReactNode
}) {
  const { place, word } = look ?? bugLook(bug)
  const way = wayOfBug(bug.bug_state, bug.status)
  const at = way ? WAY_STEPS.indexOf(way.step) : -1
  const held = way ? heldWords(place, way) : null
  return (
    <GroundBand
      id={id}
      label="This bug, and where it is on its way"
      ready
      size="bug"
      className={className}
      data-testid="bug-ground"
      scene={bugScene({ severity: bug.severity, place, step: way?.step ?? null })}
      say={
        <div className="ground-words">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            {showsSeverity(reportSourceKind(bug)) ? <SeverityBlock row={bug} explain className="sev-framed" /> : null}
            {sourceRead ? <SourceName report={bug} /> : null}
            {badges}
          </div>
          {heading ?? <h3 className="ground-title"><VitalText text={title} /></h3>}
          {children}
          {corner ? <div className="ground-corner">{corner}</div> : null}
        </div>
      }
      numbers={
        way ? (
          <div className="ground-way" data-testid="bug-way" data-step={way.step} data-hold={way.hold ?? undefined} data-back={way.back || undefined}>
            <p className="sr-only">{[wayInWords(way.step), held ?? wayHeldInWords(way)].filter(Boolean).join('. ')}</p>
            <ol aria-hidden="true">
              {WAY_STEPS.map((s, i) => (
                <li key={s} style={i === WAY_STEPS.length - 1 ? { right: '1rem' } : { left: `${FIX_PLACES[s] * 100}%` }} data-current={i === at || undefined} data-ahead={i > at || undefined}>
                  <span className="ground-step">{WAY_WORDS[s]}</span>
                  {i === at && held ? <span className="ground-under block leading-tight" data-testid="bug-way-held">{held}</span> : null}
                  {i <= at && when?.[s] && !(i === at && held) ? <span className="ground-under block leading-tight"><RelativeTime value={when[s]} /></span> : null}
                </li>
              ))}
            </ol>
          </div>
        ) : (
          <p className="ground-way ground-way-shut" data-testid="bug-way-shut">{word}</p>
        )
      }
    />
  )
}
