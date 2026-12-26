/**
 * FILE: apps/admin/src/components/upkeep/CiFindPicture.tsx
 * PURPOSE: The small drawing of a find in the CI (ADR 0162), from the runs themselves: a thin mark per run, tall when
 *          it was red and hollow when it ran again on green files, a dot per run against the time limit, or the wait
 *          for a machine beside the work. The states differ in height or shape, never only in colour, and the one
 *          strong colour is for what failed or was stopped. Its words are pictureWords (lib/ciUpkeep).
 */

import { pictureWords, type CiFindEntry, type CiRunDrawn } from '../../lib/ciUpkeep'

const W = 300
/** The find worth most is drawn higher than the others. */
const HEIGHT = { first: 48, other: 32 } as const

/** `tall` is a share of the height. */
const MARK: Readonly<Record<'green' | 'red' | 'again' | 'first', { tall: number; ink: string; hollow?: true }>> = {
  red: { tall: 1, ink: 'text-danger' },
  again: { tall: 0.6, ink: 'text-warn', hollow: true },
  green: { tall: 0.25, ink: 'text-fg-faint' },
  first: { tall: 0.25, ink: 'text-fg-faint' },
}

/** 2 px and 3 px of air at 60 runs, and no wider with fewer. A hollow mark is 3 px, because its line is 1. */
function Marks({ runs, h }: { runs: readonly CiRunDrawn[]; h: number }) {
  return runs.map((r, i) => {
    const { tall, ink, hollow } = MARK[r.is === 'limit' ? 'red' : r.is]
    const [x, height] = [i * 5, Math.round(h * tall)]
    return hollow
      ? <rect key={i} x={x + 0.5} y={h - height + 0.5} width={2} height={height - 1} fill="none" stroke="currentColor" strokeWidth={1} className={ink} data-run={r.is} />
      : <rect key={i} x={x} y={h - height} width={2} height={height} fill="currentColor" className={ink} data-run={r.is} />
  })
}

function Times({ runs, limitSeconds, h }: { runs: readonly CiRunDrawn[]; limitSeconds: number; h: number }) {
  const top = Math.max(limitSeconds, ...runs.map((r) => r.seconds ?? 0)) * 1.12
  const y = (seconds: number) => h - 2 - (seconds / top) * (h - 2)
  const line = y(limitSeconds)
  return (
    <>
      <line x1={0} x2={W} y1={line} y2={line} stroke="currentColor" strokeWidth={1} strokeDasharray="3 3" className="text-fg-secondary" />
      {runs.map((r, i) => {
        const [cx, cy] = [((i + 0.5) * W) / runs.length, y(r.seconds ?? 0)]
        return r.is === 'limit'
          ? <path key={i} d={`M${cx} ${cy - 3.5}l3.5 6.5h-7z`} fill="currentColor" className="text-danger" data-run="limit" />
          : <circle key={i} cx={cx} cy={cy} r={1.75} fill="currentColor" className="text-fg-faint" data-run="green" />
      })}
    </>
  )
}

function Wait({ waitSeconds, runSeconds, h }: { waitSeconds: number; runSeconds: number; h: number }) {
  // Work of a few seconds stays visible beside a long wait.
  const work = Math.max(4, (W * runSeconds) / Math.max(1, waitSeconds + runSeconds))
  return (
    <>
      <line x1={0} x2={W - work - 2} y1={h / 2} y2={h / 2} stroke="currentColor" strokeWidth={2} strokeDasharray="2 4" className="text-fg-secondary" data-run="wait" />
      <rect x={W - work} y={h / 2 - 9} width={work} height={18} fill="currentColor" className="text-fg-secondary" data-run="work" />
    </>
  )
}

export function CiFindPicture({ find, first = false }: { find: CiFindEntry; first?: boolean }) {
  const h = first ? HEIGHT.first : HEIGHT.other
  const words = pictureWords(find)
  if (!words) return null
  return (
    <svg viewBox={`0 0 ${W} ${h}`} preserveAspectRatio="xMinYMax" role="img" aria-label={words.says} className={`${first ? 'h-12' : 'h-8'} w-75 max-w-full`} data-testid="ci-find-picture">
      <title>{words.says}</title>
      {find.rule === 'tiny_job' ? <Wait waitSeconds={find.waitSeconds ?? 0} runSeconds={find.runSeconds ?? 0} h={h} /> : find.rule === 'time_limit' ? <Times runs={find.drawn} limitSeconds={(find.limitMinutes ?? 0) * 60} h={h} /> : <Marks runs={find.drawn} h={h} />}
    </svg>
  )
}
