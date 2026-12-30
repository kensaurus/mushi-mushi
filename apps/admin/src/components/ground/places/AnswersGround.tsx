/**
 * FILE: apps/admin/src/components/ground/places/AnswersGround.tsx
 * PURPOSE: The picture over Answers to reporters: every bug report whose writer was answered is one letter, standing
 *          as far as it got: sent and still shut, opened, or replied to. Past what fits, one letter stands for
 *          several and the soil says so.
 */

import type { ReactNode } from 'react'
import { Letter, type LetterState } from '../placeMarks'
import { PlaceGround } from '../PlaceGround'

const EACH = 26
const ROWS = 2

export interface AnswerStep {
  key: LetterState
  label: string
  /** Everything that got this far, so a later step is part of an earlier one. */
  value: number
  /** Its share of the first step; the first step has none. */
  share: string | null
}

export function AnswersGround({ steps, title, facts }: { steps: readonly AnswerStep[]; title: ReactNode; facts?: ReactNode }) {
  // A letter is drawn once, on the last step it reached.
  const standing = steps.map((s, i) => Math.max(0, s.value - (steps[i + 1]?.value ?? 0)))
  const fit = (w: number) => Math.max(1, Math.floor((w / steps.length - 30) / EACH))
  const per = (w: number) => Math.max(1, Math.ceil(Math.max(0, ...standing) / (fit(w) * ROWS)))
  return (
    <PlaceGround
      id="answers"
      label="How far the answers got"
      ready
      testId="answers-ground"
      title={title}
      facts={facts}
      scene={({ w, h, ground }) => {
        const each = w / steps.length
        const points = steps.flatMap((_, i) => [[i * each + (i ? 12 : 0), h - 34 - i * 26], [(i + 1) * each - (i < steps.length - 1 ? 12 : 0), h - 34 - i * 26]] as Array<readonly [number, number]>)
        const y = ground(points)
        let k = 0
        return {
          points,
          marks: steps.map((s, i) => Array.from({ length: Math.ceil(standing[i]! / per(w)) }, (_, n) => {
            const x = i * each + 32 + (n % fit(w)) * EACH
            return <Letter key={`${s.key}${n}`} x={x} y={y(x) - 2 - Math.floor(n / fit(w)) * 20} state={s.key} i={k++} />
          })),
        }
      }}
      numbers={(w) => (
        <>
          <dl className="ground-numbers" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }} data-place="">
            {steps.map((s) => (
              <div key={s.key} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 pr-4">
                <dt className="ground-count order-2 font-semibold">{s.label}</dt>
                <dd className="contents">
                  <span className="ground-count order-1"><span className="ground-n tabular-nums">{s.value.toLocaleString('en-US')}</span></span>
                  {/* A real space: read aloud or copied, "10" and "25%" ran together as "1025%". */}
                  {s.share ? <>{' '}<span className="ground-under order-3 basis-full tabular-nums">{s.share}</span></> : null}
                </dd>
              </div>
            ))}
          </dl>
          {per(w) > 1 ? <div className="ground-notes">One letter is up to {per(w)} reports.</div> : null}
        </>
      )}
    />
  )
}
