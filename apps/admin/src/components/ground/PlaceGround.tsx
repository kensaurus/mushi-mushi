/**
 * FILE: apps/admin/src/components/ground/PlaceGround.tsx
 * PURPOSE: The picture over an inner page: the page's answer in the heading face, what was counted standing on the
 *          same ground as Home's (ADR 0168), and the numbers on the soil under it. Lower than Home's, so the list
 *          stays on the first screen. The page decides what is drawn; this only gives it its place.
 */

import type { ReactNode } from 'react'
import { GroundBand, type GroundScene } from './GroundBand'

export interface PlaceNumber {
  n: number | string | null
  label: ReactNode
  /** Its mark is drawn before it, so the picture needs no legend. */
  mark?: ReactNode
  tone?: 'bad' | 'plain'
}

export function PlaceGround({ id, label, ready, title, facts, action, scene, numbers, left, tall, testId }: {
  id: string
  label: string
  ready: boolean
  title: ReactNode
  facts?: ReactNode
  action?: ReactNode
  scene: (box: { w: number; h: number; ground: (points: GroundScene['points']) => (x: number) => number }) => GroundScene
  numbers: readonly PlaceNumber[] | ((width: number) => ReactNode)
  /** What was counted and has no room in the picture at this width. */
  left?: (width: number) => string | null
  /** Room for a second row under the title on a wide screen; `narrow`: only until the row fits in one. */
  tall?: 'narrow' | 'always'
  testId?: string
}) {
  return (
    <GroundBand
      id={id}
      label={label}
      ready={ready}
      size="place"
      className={tall ? `ground-place ground-place-tall-${tall}` : 'ground-place'}
      data-testid={testId}
      say={
        <div className="ground-words ground-words-beside">
          <div className="min-w-0">
            <h2 className="ground-title">{title}</h2>
            {facts ? <p className="mt-0.5 text-base leading-snug text-fg">{facts}</p> : null}
          </div>
          {action}
        </div>
      }
      scene={scene}
      numbers={
        typeof numbers === 'function' ? numbers : (width: number) => (
          <ul className="ground-numbers ground-numbers-place">
            {numbers.map((x, i) => (
              <li key={i} className="flex min-w-0 items-center gap-2" data-tone={x.tone}>
                {x.mark ? <svg width={26} height={30} viewBox="-13 -28 26 30" aria-hidden="true" className="shrink-0">{x.mark}</svg> : null}
                <span className="ground-count"><span className="ground-n tabular-nums">{typeof x.n === 'number' ? x.n.toLocaleString('en-US') : x.n ?? '–'}</span> {x.label}</span>
              </li>
            ))}
            {left?.(width) ? <li className="ground-under self-center">{left(width)}</li> : null}
          </ul>
        )
      }
    />
  )
}
