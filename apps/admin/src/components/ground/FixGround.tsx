/**
 * FILE: apps/admin/src/components/ground/FixGround.tsx
 * PURPOSE: The picture over Fixes (ADR 0168). `FixGround` stands in the pane: one bug, where it is on its way,
 *          what it is called and its one next step. The five steps are written on the soil under their places
 *          and the step it is at says what holds it. `QueueGround` stands over the list where only the list fits
 *          (a narrow window, a phone): what to do first (lib/queueLead) over that same bug.
 *
 *          A bug climbs only while it is being fixed; a live fix is a flag; a tree stands only where somebody
 *          saw it work. The steps are lib/bugWay's, the same as on the bug's own page.
 */

import type { ReactNode } from 'react'
import { bugTitle } from '../../lib/plainTitle'
import { WAY_STEPS, type WayStep } from '../../lib/bugWay'
import { queueRowLabel, wayOfFix, type FixQueueRow } from '../../lib/fixQueue'
import { FIX_PLACES, fixGround, type Point } from '../../lib/groundShape'
import type { PageLead } from '../../lib/pageContext'
import { BugStateBadge } from '../fixes/BugStateBadge'
import { WAY_WORDS, wayHeldInWords, wayInWords } from '../signal/BugWay'
import { TitleWithId } from '../TitleWithId'
import { RelativeTime, SeverityPill } from '../ui'
import { GroundBand, GroundSay, type GroundScene } from './GroundBand'
import { severityLook } from '../../lib/severityTraffic'
import { Bug, Flag, Tree } from './marks'

type Way = NonNullable<ReturnType<typeof wayOfFix>>

const BUG = 34

function fixScene(row: FixQueueRow | null, way: Way | null) {
  return ({ w, h, ground }: { w: number; h: number; ground: (points: readonly Point[]) => (x: number) => number }): GroundScene => {
    const points = fixGround(w, h)
    const y = ground(points)
    const at = way ? FIX_PLACES[way.step] * w + BUG / 2 : 0
    const tilt = (Math.atan2(y(at + 6) - y(at - 6), 12) * 180) / Math.PI
    return {
      points,
      kenji: { at: (way?.step === 'confirmed' ? 0.74 : 0.92) * w, pose: way?.hold ? 'magnify' : 'laptop' },
      marks: !row || !way ? null : way.step === 'live' ? <Flag x={at} y={y(at)} /> : way.step === 'confirmed' ? <Tree x={at} y={y(at)} /> : <Bug x={at} y={y(at) - 1} size={BUG} severity={severityLook(row.severity).key} tilt={tilt} />,
    }
  }
}

/** What holds the bug at its step, in words under the step. */
function heldWords(row: FixQueueRow, way: Way): string | null {
  if (way.hold === 'failed') return 'The fix failed'
  if (row.bug_state.state === 'ready_to_review') return 'Written, waits for your review'
  if (way.hold === 'person') return way.step === 'fixing' ? 'Stopped, waits for you' : 'Waits for you'
  return way.step === 'live' ? 'Not confirmed yet' : null
}

export function FixGround({ row, children, className }: { row: FixQueueRow; /** Its next step, as buttons. */ children?: ReactNode; className?: string }) {
  const state = row.bug_state
  const way = wayOfFix(row)
  const when: Partial<Record<WayStep, string | null | undefined>> = { fixing: row.attempt?.id ? row.at : null, live: state.live_since }
  const at = way ? WAY_STEPS.indexOf(way.step) : -1
  return (
    <GroundBand
      id="fixes"
      label="This bug, and where it is on its way"
      ready
      size="pane"
      className={className}
      data-testid="fix-ground"
      scene={fixScene(row, way)}
      say={
        <div className="ground-words" data-testid="fix-ground-say">
          <div className="min-w-0">
            <div className="mb-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <BugStateBadge state={state.state} label={queueRowLabel(state)} className="font-semibold" />
              {row.severity ? <SeverityPill severity={row.severity} /> : null}
            </div>
            <h3 className="ground-title">{row.title ? <TitleWithId text={bugTitle(row.title, Number.POSITIVE_INFINITY)} /> : 'Untitled bug'}</h3>
          </div>
          {children}
        </div>
      }
      numbers={
        way ? (
          <div className="ground-way" data-testid="bug-way" data-step={way.step} data-hold={way.hold ?? undefined} data-back={way.back || undefined}>
            <p className="sr-only">{[wayInWords(way.step), wayHeldInWords(way)].filter(Boolean).join('. ')}</p>
            <ol aria-hidden="true">
              {WAY_STEPS.map((s, i) => (
                <li key={s} style={i === WAY_STEPS.length - 1 ? { right: '1rem' } : { left: `${FIX_PLACES[s] * 100}%` }} data-current={i === at || undefined} data-ahead={i > at || undefined}>
                  <span className="ground-step">{WAY_WORDS[s]}</span>
                  {i === at && heldWords(row, way) ? <span className="ground-under block leading-tight">{heldWords(row, way)}</span> : null}
                  {i <= at && when[s] ? <span className="ground-under block leading-tight"><RelativeTime value={when[s]} /></span> : null}
                </li>
              ))}
            </ol>
          </div>
        ) : null
      }
    />
  )
}

export function QueueGround({ row, lead, reading, purpose }: { /** The bug that waits first. */ row: FixQueueRow | null; lead: PageLead | null; reading: boolean; purpose: string }) {
  return (
    <GroundBand
      id="fixes"
      label="What to do now"
      ready={!reading}
      size="pane"
      data-testid="queue-ground"
      scene={fixScene(row, row ? wayOfFix(row) : null)}
      say={<GroundSay lead={lead} purpose={purpose} reading={reading} testId="queue-say" />}
    />
  )
}
