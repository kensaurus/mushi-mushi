/**
 * FILE: apps/admin/src/components/ground/places/IntegrationsGround.tsx
 * PURPOSE: The picture over Integrations: every service on its pole. A wire runs from one that works to the next
 *          and lights its sign; the wire of a broken one hangs down; one that is not connected has a dashed
 *          pole and no wire. Pressing a sign opens that service, as its row under the picture does.
 */

import type { CSSProperties, ReactNode } from 'react'
import type { ConnectionState } from '../../ui/ConnectionStatus'
import { BrandIcon } from '../../ui/BrandIcon'
import type { GridTile, GridToolId } from '../../integrations/connectionGridModel'
import { Pole } from '../placeMarks'
import type { GroundScene } from '../GroundBand'
import { PlaceGround } from '../PlaceGround'

type Lit = 'on' | 'broken' | 'dark' | 'off'
/** @internal Exported for tests. Green is only for a check that ran and passed. */
export function signState(t: Pick<GridTile, 'view' | 'neverChecked' | 'unread'>): Lit {
  const s: ConnectionState = t.view.state
  if (s === 'not_connected') return 'off'
  if (t.unread || t.neverChecked || t.view.stale || s === 'checking' || s === 'paused') return 'dark'
  return s === 'working' ? 'on' : 'broken'
}

export function IntegrationsGround({ tiles, order, ready = true, title, facts, action, onOpen }: {
  tiles: readonly GridTile[]
  order: readonly GridToolId[]
  /** Every service has answered whether it is set up. Before that nothing is drawn or counted. */
  ready?: boolean
  title: ReactNode
  facts?: ReactNode
  action?: ReactNode
  onOpen: (id: GridToolId) => void
}) {
  const all = order.map((id) => tiles.find((t) => t.id === id)).filter((t): t is GridTile => Boolean(t)).map((t) => ({ t, lit: signState(t) }))
  // The ones on the wire first, so the wire is one line; the empty poles stand after them.
  const row = [...all.filter((x) => x.lit !== 'off'), ...all.filter((x) => x.lit === 'off')]
  const count = (l: Lit) => all.filter((x) => x.lit === l).length
  const fit = (w: number) => {
    const each = Math.min(112, (w - 32) / row.length)
    const n = each < 54 ? Math.max(1, Math.floor((w - 32) / 54)) : row.length
    return { shown: row.slice(0, n), step: Math.min(112, (w - 32) / n) }
  }
  return (
    <PlaceGround
      id="integrations"
      label="Connection status"
      ready={ready}
      testId="integrations-ground"
      title={title}
      facts={facts}
      action={action}
      scene={({ w, h, ground }) => {
        const points: GroundScene['points'] = [[0, h - 40], [w * 0.35, h - 34], [w * 0.7, h - 44], [w, h - 38]]
        const y = ground(points)
        const { shown, step } = fit(w)
        const at = shown.map((x, i) => ({ ...x, x: 16 + step / 2 + i * step }))
        const top = h - 88
        const wired = at.filter((p) => p.lit !== 'off')
        return {
          points,
          marks: (
            <>
              {at.map((p, i) => <Pole key={p.t.id} x={p.x} y={y(p.x)} h={y(p.x) - top} off={p.lit === 'off'} i={i} />)}
              {wired.slice(1).map((p, i) => {
                const a = wired[i]!
                const mid = (a.x + p.x) / 2
                if (a.lit === 'broken' || p.lit === 'broken') {
                  const [from, dir] = a.lit === 'broken' ? [p, -1] : [a, 1]
                  return <path key={p.t.id} d={`M${from.x} ${top + 5}q${dir * step * 0.2} 6 ${dir * step * 0.24} 40`} className="fill-none stroke-danger" strokeWidth={3} strokeLinecap="round" />
                }
                const d = `M${a.x} ${top + 5}Q${mid} ${top + 22} ${p.x} ${top + 5}`
                const lit = a.lit === 'on' && p.lit === 'on'
                return (
                  <g key={p.t.id}>
                    <path d={d} pathLength={1} className="ground-wire fill-none stroke-ground-ink" strokeWidth={lit ? 8 : 2} style={{ '--i': i } as CSSProperties} />
                    {lit ? <path d={d} pathLength={1} className="ground-wire fill-none stroke-ok" strokeWidth={5} style={{ '--i': i } as CSSProperties} /> : null}
                  </g>
                )
              })}
            </>
          ),
          over: at.map((p, i) => (
            <button
              key={p.t.id}
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              className="ground-plate"
              data-lit={p.lit}
              style={{ left: p.x, top, '--i': i } as CSSProperties}
              title={p.t.label}
              onClick={() => onOpen(p.t.id)}
            >
              <BrandIcon brand={p.t.brand} size={p.lit === 'off' ? 20 : 28} decorative />
              {p.lit === 'on' || p.lit === 'broken' ? (
                <svg viewBox="0 0 12 12" className={`ground-plate-mark ${p.lit === 'on' ? 'bg-ok' : 'bg-danger'}`}>
                  <path d={p.lit === 'on' ? 'M2.8 6.3 5 8.5l4.2-5' : 'M3.4 3.4l5.2 5.2m0-5.2-5.2 5.2'} className="fill-none stroke-ground-paper" strokeWidth={2} strokeLinecap="round" />
                </svg>
              ) : null}
            </button>
          )),
        }
      }}
      numbers={(w) => {
        if (!ready) return <ul className="ground-numbers ground-numbers-place"><li className="ground-count">Nothing counted yet</li></ul>
        const left = row.length - fit(w).shown.length
        const items: Array<[number, string, string]> = [
          [count('broken'), 'not working', 'border-2 border-ground-paper bg-danger'],
          [count('on'), 'working', 'border-2 border-ground-paper bg-ok'],
          [count('dark'), 'not checked or paused', 'bg-sev-unrated'],
          [count('off'), 'not connected', 'border-2 border-dashed border-on-deep'],
        ]
        return (
          <ul className="ground-numbers ground-numbers-place">
            {items.filter(([n], i) => n > 0 || i === 1).map(([n, word, cls]) => (
              <li key={word} className="flex items-center gap-2">
                <span aria-hidden="true" className={`size-5 rounded-full ${cls}`} />
                <span className="ground-count"><span className="ground-n tabular-nums">{n}</span> {word}</span>
              </li>
            ))}
            {left > 0 ? <li className="ground-under self-center">{left} more in the list</li> : null}
          </ul>
        )
      }}
    />
  )
}
