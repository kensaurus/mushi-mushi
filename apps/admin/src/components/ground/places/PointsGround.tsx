/**
 * FILE: apps/admin/src/components/ground/places/PointsGround.tsx
 * PURPOSE: The picture over Thank-you points: the tiers as steps in the ground, low to high, and on each step the
 *          people who stand there. Past what fits, one figure stands for several and the soil says so.
 */

import type { ReactNode } from 'react'
import type { TierStep } from '../../rewards/tierLadder'
import { Person } from '../placeMarks'
import { PlaceGround } from '../PlaceGround'

const EACH = 18

export function PointsGround({ steps, title, facts }: { steps: readonly TierStep[]; title: ReactNode; facts?: ReactNode }) {
  const unit = (w: number) => {
    const room = Math.max(1, Math.floor((w / steps.length - 26) / EACH)) * 2
    return Math.max(1, Math.ceil(Math.max(0, ...steps.map((s) => s.people)) / room))
  }
  return (
    <PlaceGround
      id="points"
      label="Who stands on which step"
      ready
      testId="points-ground"
      title={title}
      facts={facts}
      scene={({ w, h, ground }) => {
        const each = w / steps.length
        const rise = Math.min(26, 84 / Math.max(1, steps.length - 1))
        const points = steps.flatMap((_, i) => [[i * each + (i ? 12 : 0), h - 34 - i * rise], [(i + 1) * each - (i < steps.length - 1 ? 12 : 0), h - 34 - i * rise]] as Array<readonly [number, number]>)
        const y = ground(points)
        const per = unit(w)
        const cols = Math.max(1, Math.floor((each - 26) / EACH))
        let k = 0
        return {
          points,
          marks: steps.map((s, i) => Array.from({ length: Math.ceil(s.people / per) }, (_, n) => {
            const x = i * each + 26 + (n % cols) * EACH
            return <Person key={`${s.slug}${n}`} x={x} y={y(x) - Math.floor(n / cols) * 12} i={k++} />
          })),
        }
      }}
      numbers={(w) => (
        <>
          <ul className="ground-numbers" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }} data-place="">
            {steps.map((s) => (
              <li key={s.slug} className="min-w-0" data-testid="rewards-tier-step">
                <span className="ground-count"><span className="ground-n tabular-nums">{s.people.toLocaleString('en-US')}</span> <span className="font-semibold">{s.name}</span></span>
                <span className="ground-under block">{s.points == null ? 'no longer set' : `from ${s.points.toLocaleString('en-US')} points`}</span>
              </li>
            ))}
          </ul>
          {unit(w) > 1 ? <div className="ground-notes">One figure is up to {unit(w)} people.</div> : null}
        </>
      )}
    />
  )
}
