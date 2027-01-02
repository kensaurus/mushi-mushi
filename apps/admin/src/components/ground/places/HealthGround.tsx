/**
 * FILE: apps/admin/src/components/ground/places/HealthGround.tsx
 * PURPOSE: The picture over Health: one lamp for each thing Mushi Mushi runs, on the wires over the ground. What
 *          failed or is late comes first, larger and lower. A server that lists every scheduled job gets a lamp
 *          for each; else the jobs known by name and the kinds of AI call, few enough to have their names.
 */

import type { ReactNode } from 'react'
import { cronJobState } from '../../health/cronJobState'
import { jobName, type HealthProblem } from '../../health/healthProblems'
import type { CronJobHealth } from '../../health/KnownJobList'
import type { LlmHealth } from '../../health/llmHealth'
import { KNOWN_JOBS, type ScheduledJobRow } from '../../health/scheduledJobs'
import { taskName } from '../../../lib/llmOperations'
import { Lamp, type LampState } from '../placeMarks'
import type { GroundScene } from '../GroundBand'
import { PlaceGround } from '../PlaceGround'

export interface HealthLamp {
  id: string
  name: string
  state: LampState
  /** A kind of AI call, not a scheduled job: how many it made and how many failed. */
  calls?: { errors: number; of: number }
}

/** Above this share of failed calls the page itself says that something is wrong. */
const ERROR_LIMIT = 0.05
const callsFail = (f: { calls: number; errors: number }) => f.calls > 0 && f.errors / f.calls > ERROR_LIMIT
/** So many lamps still have room for their names, on a wide screen. */
const NAMED = 16

function lampOf(j: Pick<ScheduledJobRow, 'word' | 'failed' | 'late'>): LampState {
  if (j.word === 'OK') return 'ok'
  if (j.word === 'Off') return 'off'
  if (j.word === 'Not checked') return 'unread'
  if (j.word === 'Running') return 'running'
  return j.late && !j.failed ? 'late' : 'failed'
}

/** @internal Exported for tests. Every lamp, what needs somebody first. */
export function healthLamps(jobs: readonly ScheduledJobRow[] | null, byJob: Record<string, CronJobHealth> | undefined, byFunction: LlmHealth['byFunction']): HealthLamp[] {
  const lamps: HealthLamp[] = jobs
    ? jobs.map((j) => ({ id: j.jobname, name: jobName(j.key).replace(/[-_]/g, ' '), state: lampOf(j) }))
    : [
        ...(byJob ? KNOWN_JOBS.map((job) => {
          const s = cronJobState(byJob[job])
          // The AI calls of a job hang on its own lamp: a job can end well over calls that failed.
          const f = byFunction?.[job]
          const calls = !s.failed && f && callsFail(f) ? { calls: { errors: f.errors, of: f.calls } } : {}
          return { id: job, name: jobName(job), state: s.failed || (f && callsFail(f)) ? 'failed' as const : s.overdue ? 'late' as const : s.tone === 'ok' ? 'ok' as const : 'unread' as const, ...calls }
        }) : []),
        ...Object.entries(byFunction ?? {}).filter(([fn, f]) => f.calls > 0 && !(byJob && (KNOWN_JOBS as readonly string[]).includes(fn))).sort((a, b) => b[1].calls - a[1].calls)
          .map(([fn, f]) => ({ id: fn, name: taskName(fn), state: callsFail(f) ? 'failed' as const : 'ok' as const, calls: { errors: f.errors, of: f.calls } })),
      ]
  return lamps.sort((a, b) => RANK[a.state] - RANK[b.state])
}

const RANK: Record<LampState, number> = { failed: 0, late: 1, running: 2, unread: 3, ok: 4, off: 5 }

const sentenceCase = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`

const CALL_ROWS = 4

/** The red lamps that are a kind of AI call: the scheduled jobs have a row of their own in the list. */
export function failedCallLamps(lamps: readonly HealthLamp[], window: string, /** Set when the server read only its newest calls. */ newest?: number): HealthProblem[] {
  const red = lamps.filter((l) => l.state === 'failed' && l.calls)
  const rows: HealthProblem[] = red.slice(0, red.length > CALL_ROWS ? CALL_ROWS - 1 : CALL_ROWS).map((l) => ({
    id: `calls-${l.id}`,
    // One failed call is a fact and no outage yet.
    tone: l.calls!.errors > 1 ? 'danger' as const : 'warn' as const,
    title: `${sentenceCase(l.name)}: ${l.calls!.errors} of ${l.calls!.of} AI calls failed`,
    detail: newest ? `Among the newest ${newest} calls of the last ${window}.` : `In the last ${window}.`,
    action: { kind: 'tab' as const, tab: 'llm' as const, label: 'See failed calls' },
  }))
  // Everything fails at once when a provider is down: that is one thing to know, not a row for each kind.
  const more = red.length - rows.length
  return more > 0 ? [...rows, { ...rows[0]!, id: 'calls-more', title: `AI calls of ${more} more kinds failed` }] : rows
}

/**
 * @internal Exported for tests. The title says what the lamps show; what waits below is not a lamp, so it is named
 * as such. A job nobody could read is never called running. Jobs that are off on purpose are not counted.
 */
export function healthTitle(lamps: readonly HealthLamp[], waiting: number, jobsUnread = false): string {
  const bad = lamps.filter(isBad)
  const first = bad[0]
  const counted = lamps.filter((l) => l.state !== 'off').length
  const unread = lamps.filter((l) => l.state === 'unread').length
  if (!first && jobsUnread) return 'The scheduled jobs could not be read'
  if (!first && unread === counted) return 'No job has run yet'
  if (!first && unread > 0) return `${counted - unread} of ${counted} are working`
  if (!first) return waiting === 0 ? 'Everything is running' : waiting === 1 ? 'All jobs run. One thing needs you' : `All jobs run. ${waiting} things need you`
  if (bad.length > 1) return `${bad.length} of ${counted} ${lamps.some((l) => l.calls) ? 'parts' : 'jobs'} have a problem`
  return `${sentenceCase(first.name)} ${first.state === 'late' ? 'is late' : 'has errors'}`
}

const isBad = (l: Pick<HealthLamp, 'state'>) => l.state === 'failed' || l.state === 'late'
/** Kinds of AI call keep their names: past what fits, the rest is counted in words. What needs somebody is first. */
const named = (lamps: readonly HealthLamp[]) => lamps.length <= NAMED || lamps.some((l) => l.calls)
/** The room of a large lamp with its name. */
const LARGE = 96

/** @internal Exported for tests. A few lamps hang in one row with their names. Of many, what needs somebody hangs large at the left. */
export function layLamps(lamps: readonly HealthLamp[], w: number) {
  const side = w < 640 ? 16 : 24
  const wide = w - 2 * side
  const names = w >= 900 && named(lamps)
  const shown = names ? lamps.slice(0, NAMED) : lamps
  const large = names ? [] : lamps.filter(isBad).slice(0, Math.max(1, Math.floor((wide * 0.5) / LARGE)))
  const others = shown.filter((l) => !large.includes(l))
  const room = wide - large.length * LARGE
  const perRow = Math.max(4, Math.floor(room / (names ? 92 : w < 640 ? 18 : 24)))
  // A large lamp and its name take the height of two rows.
  const rows = Math.min(3, Math.max(large.length > 0 ? 2 : 1, Math.ceil(others.length / perRow)))
  const inRow = Math.max(1, Math.min(perRow, Math.ceil(others.length / rows)))
  return { side, wide, named: names, large, rest: others.slice(0, rows * inRow), rows, inRow, step: room / inRow }
}

export function HealthGround({ lamps, title, facts }: { lamps: readonly HealthLamp[]; title: ReactNode; facts?: ReactNode }) {
  const n = (s: LampState) => lamps.filter((l) => l.state === s).length
  const mark = (s: LampState) => <g transform={s === 'failed' || s === 'late' ? 'translate(0 -29) scale(.68)' : 'translate(0 -27) scale(1.1)'}><Lamp x={0} y={0} state={s} i={0} /></g>
  const figures = [
    { n: n('failed'), label: 'with errors', tone: 'bad' as const, mark: mark('failed') },
    { n: n('late'), label: 'late', tone: 'bad' as const, mark: mark('late') },
    { n: n('running'), label: 'running now', mark: mark('running') },
    { n: n('ok'), label: 'working', mark: mark('ok') },
    { n: n('unread'), label: 'not checked', mark: mark('unread') },
    { n: n('off'), label: 'off on purpose', mark: mark('off') },
  ]
  return (
    <PlaceGround
      id="health"
      label="Everything Mushi Mushi runs"
      ready
      testId="health-ground"
      tall={!named(lamps) || lamps.length < 10 ? undefined : lamps.length <= 12 ? 'narrow' : 'always'}
      title={title}
      facts={facts}
      scene={({ w, h, ground }) => {
        const points: GroundScene['points'] = [[0, h - 36], [w * 0.4, h - 30], [w * 0.75, h - 40], [w, h - 34]]
        const y = ground(points)
        const { side, wide, named: names, large, rest, rows, inRow, step } = layLamps(lamps, w)
        // A red lamp hangs lower, and its name must clear the wire of the second row.
        const drop = names ? (rows > 1 ? 88 : 72) : 30
        const top = h - 54 - rows * drop
        const sag = (x: number) => 10 * Math.sin((Math.PI * (x - side)) / Math.max(1, wide))
        const hung = [
          ...large.map((l, i) => ({ ...l, x: side + (i + 0.5) * LARGE, row: 0, big: true })),
          ...rest.map((l, i) => ({ ...l, x: side + large.length * LARGE + ((i % inRow) + 0.5) * step, row: Math.floor(i / inRow), big: false })),
        ].map((l) => ({ ...l, y: top + l.row * drop + sag(l.x) }))
        const words = hung.filter((l) => names || l.big)
        return {
          points,
          marks: (
            <>
              {[side - 6, w - side + 6].map((x) => <path key={x} d={`M${x} ${y(x) + 2}V${top - 8}`} className="stroke-ground-wood" strokeWidth={5} strokeLinecap="round" />)}
              {Array.from({ length: rows }, (_, r) => {
                // The large ones hang from the first wire; the others start beside them.
                const from = r === 0 ? side - 6 : side + large.length * LARGE
                return <path key={r} d={`M${from} ${top + r * drop + (r === 0 ? 0 : sag(from))}Q${(from + w) / 2} ${top + r * drop + 20} ${w - side + 6} ${top + r * drop}`} className="fill-none stroke-ground-ink" strokeWidth={2} />
              })}
              {hung.map((l, i) => (
                <g key={l.id} transform={`translate(${l.x} ${l.y}) scale(${names || l.big ? 1.35 : 1})`}>
                  <title>{l.name}</title>
                  <Lamp x={0} y={0} state={l.state} small={!names && !l.big} i={i} />
                </g>
              ))}
            </>
          ),
          over: words.map((l) => <span key={l.id} className="ground-lamp-name" style={{ left: l.x, top: l.y + 34 + (isBad(l) ? 24 : 0), maxWidth: (l.big ? LARGE : step) - 4 }} aria-hidden="true">{l.name}</span>),
        }
      }}
      left={(w) => {
        if (w === 0) return null
        const { large, rest } = layLamps(lamps, w)
        const n = lamps.length - large.length - rest.length
        return n > 0 ? `${n} more, not drawn` : null
      }}
      numbers={figures.filter((f) => f.n > 0)}
    />
  )
}
