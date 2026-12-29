/**
 * FILE: apps/admin/src/components/ground/places/HealthGround.tsx
 * PURPOSE: The picture over Health: one lamp for each thing Mushi Mushi runs, on the wires over the ground. What
 *          failed or is late comes first, larger and lower. A server that lists every scheduled job gets a lamp
 *          for each; else the jobs known by name and the kinds of AI call, few enough to have their names.
 */

import type { ReactNode } from 'react'
import { cronJobState } from '../../health/cronJobState'
import { jobName } from '../../health/healthProblems'
import type { CronJobHealth } from '../../health/KnownJobList'
import type { LlmHealth } from '../../health/llmHealth'
import { KNOWN_JOBS, type ScheduledJobRow } from '../../health/scheduledJobs'
import { Lamp, type LampState } from '../placeMarks'
import type { GroundScene } from '../GroundBand'
import { PlaceGround } from '../PlaceGround'

export interface HealthLamp { id: string; name: string; state: LampState }

/** Above this share of failed calls the page itself says that something is wrong. */
const ERROR_LIMIT = 0.05
/** So many lamps still have room for their names, on a wide screen. */
const NAMED = 16

function lampOf(j: Pick<ScheduledJobRow, 'word' | 'failed' | 'late'>): LampState {
  if (j.word === 'OK') return 'ok'
  if (j.word === 'Off' || j.word === 'Not checked') return 'off'
  if (j.word === 'Running') return 'running'
  return j.late && !j.failed ? 'late' : 'failed'
}

/** @internal Exported for tests. Every lamp, what needs somebody first. */
export function healthLamps(jobs: readonly ScheduledJobRow[] | null, byJob: Record<string, CronJobHealth> | undefined, byFunction: LlmHealth['byFunction']): HealthLamp[] {
  const lamps: HealthLamp[] = jobs
    ? jobs.map((j) => ({ id: j.jobname, name: jobName(j.key), state: lampOf(j) }))
    : [
        ...(byJob ? KNOWN_JOBS.map((job) => {
          const s = cronJobState(byJob[job])
          return { id: job, name: jobName(job), state: s.failed ? 'failed' as const : s.overdue ? 'late' as const : s.tone === 'ok' ? 'ok' as const : 'off' as const }
        }) : []),
        ...Object.entries(byFunction ?? {}).filter(([fn, f]) => f.calls > 0 && !(KNOWN_JOBS as readonly string[]).includes(fn)).sort((a, b) => b[1].calls - a[1].calls).slice(0, NAMED - KNOWN_JOBS.length)
          .map(([fn, f]) => ({ id: fn, name: fn.replaceAll('-', ' '), state: f.errors / f.calls > ERROR_LIMIT ? 'failed' as const : 'ok' as const })),
      ]
  return lamps.sort((a, b) => RANK[a.state] - RANK[b.state])
}

const RANK: Record<LampState, number> = { failed: 0, late: 1, running: 2, ok: 3, off: 4 }

/** @internal Exported for tests. The title says what the lamps show; what waits below is not a lamp, so it is named as such. */
export function healthTitle(lamps: readonly HealthLamp[], waiting: number): string {
  const bad = lamps.filter((l) => l.state === 'failed' || l.state === 'late')
  const first = bad[0]
  if (!first) return waiting === 0 ? 'Everything is running' : waiting === 1 ? 'All jobs run. One thing needs you' : `All jobs run. ${waiting} things need you`
  if (bad.length > 1) return `${bad.length} of ${lamps.length} jobs have a problem`
  return `${first.name.charAt(0).toUpperCase()}${first.name.slice(1)} ${first.state === 'late' ? 'is late' : 'has errors'}`
}

export function HealthGround({ lamps, title, facts }: { lamps: readonly HealthLamp[]; title: ReactNode; facts?: ReactNode }) {
  const n = (s: LampState) => lamps.filter((l) => l.state === s).length
  const mark = (s: LampState) => <g transform={s === 'failed' || s === 'late' ? 'translate(0 -29) scale(.68)' : 'translate(0 -27) scale(1.1)'}><Lamp x={0} y={0} state={s} i={0} /></g>
  const figures = [
    { n: n('failed'), label: 'with errors', tone: 'bad' as const, mark: mark('failed') },
    { n: n('late'), label: 'late', tone: 'bad' as const, mark: mark('late') },
    { n: n('running'), label: 'running now', mark: mark('running') },
    { n: n('ok'), label: 'working', mark: mark('ok') },
    { n: n('off'), label: 'off or not checked', mark: mark('off') },
  ]
  return (
    <PlaceGround
      id="health"
      label="Everything Mushi Mushi runs"
      ready
      testId="health-ground"
      title={title}
      facts={facts}
      scene={({ w, h, ground }) => {
        const points: GroundScene['points'] = [[0, h - 36], [w * 0.4, h - 30], [w * 0.75, h - 40], [w, h - 34]]
        const y = ground(points)
        // On a narrow screen the names would lie over one another: the rows under the picture have them.
        const named = lamps.length <= NAMED && w >= 900
        const side = w < 640 ? 16 : 24
        const wide = w - 2 * side
        const perRow = Math.max(4, Math.floor(wide / (named ? 92 : 24)))
        const rows = Math.min(3, Math.ceil(lamps.length / perRow))
        const inRow = Math.min(perRow, Math.ceil(lamps.length / rows))
        const step = wide / Math.max(1, inRow)
        const drop = named ? 72 : 30
        const top = h - 48 - rows * drop - (named ? 6 : 6)
        const sag = (x: number) => 10 * Math.sin((Math.PI * (x - side)) / Math.max(1, wide))
        const at = lamps.slice(0, rows * inRow).map((l, i) => {
          const r = Math.floor(i / inRow)
          const x = side + step / 2 + (i % inRow) * step
          return { ...l, x, y: top + r * drop + sag(x) }
        })
        return {
          points,
          marks: (
            <>
              {[side - 6, w - side + 6].map((x) => <path key={x} d={`M${x} ${y(x) + 2}V${top - 8}`} className="stroke-ground-wood" strokeWidth={5} strokeLinecap="round" />)}
              {Array.from({ length: rows }, (_, r) => (
                <path key={r} d={`M${side - 6} ${top + r * drop}Q${w / 2} ${top + r * drop + 20} ${w - side + 6} ${top + r * drop}`} className="fill-none stroke-ground-ink" strokeWidth={2} />
              ))}
              {at.map((l, i) => (
                <g key={l.id} transform={`translate(${l.x} ${l.y}) scale(${named ? 1.35 : 1})`}>
                  <title>{l.name}</title>
                  <Lamp x={0} y={0} state={l.state} i={i} />
                </g>
              ))}
            </>
          ),
          over: named ? at.map((l) => <span key={l.id} className="ground-lamp-name" style={{ left: l.x, top: l.y + 34 + (l.state === 'failed' || l.state === 'late' ? 24 : 0), maxWidth: step - 4 }} aria-hidden="true">{l.name}</span>) : null,
        }
      }}
      numbers={figures.filter((f) => f.n > 0)}
    />
  )
}
