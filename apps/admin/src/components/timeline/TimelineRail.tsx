/**
 * FILE: apps/admin/src/components/timeline/TimelineRail.tsx
 * PURPOSE: The Timeline's picture (ADR 0072, ADR 0163): one stop per release (or per check when the app
 *          has no releases) on one line, each at its date. Over the line stands the score of a typical
 *          screen, under it hang the bugs with a fix, so "is the app better?" is a line that climbs.
 *          Pick a stop by clicking it or with the arrow keys; the picked stop stays in view.
 *
 *          The shape on the line says what a stop is: solid for a release that is out, an outline for a
 *          draft, dots for work after the last release. A stop without a score gets no point, and none
 *          is guessed between two that have one.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { consoleDate } from '../../lib/format'
import { StatusMark } from '../signal/StatusMark'
import { formatCost, stopKind, stopPlaces, typicalScore, type StopKind, type TimelinePoint } from '../../lib/timeline'

/** The period a stop's counts cover: one release, one run, or the work since the last release. */
function pointSpan(kind: TimelinePoint['kind']): string {
  return kind === 'run' ? 'in this run' : kind === 'unreleased' ? 'since the last release' : 'in this release'
}

/**
 * @internal Exported for tests. A stop's bugs, by the month tile's rule and word (r8 follow-up, ADR
 * 0139: "128 fixed in this run" counted reports.fixed_at and said "fixed" beside "Bugs with a fix,
 * last 30 days"). Null when there are none or the repairs were not read (the stop's detail says which).
 */
export function stopFixWords(p: Pick<TimelinePoint, 'reports_closed' | 'kind'>): string | null {
  return p.reports_closed ? `${p.reports_closed} with a fix ${pointSpan(p.kind)}` : null
}

const KIND_WORDS: Record<StopKind, string> = { out: 'released', draft: 'a draft', unreleased: 'not released yet', check: 'a check', failed: 'a check that failed' }
const LEGEND: Partial<Record<StopKind, string>> = { draft: 'Draft', unreleased: 'Not released yet', failed: 'Check that failed' }
/** A failed check is the console's own ✕: its colour is never the only difference. */
const KIND_MARK: Record<Exclude<StopKind, 'failed'>, string> = {
  out: 'border-2 border-fg bg-fg',
  check: 'border-2 border-fg bg-fg',
  draft: 'border-2 border-fg bg-surface',
  unreleased: 'border-2 border-dotted border-fg bg-surface',
}

function StopMark({ kind }: { kind: StopKind }) {
  if (kind === 'failed') return <span aria-hidden="true" data-stop={kind} className="inline-grid size-4 place-items-center rounded-full bg-surface"><StatusMark status="failed" /></span>
  return <span aria-hidden="true" data-stop={kind} className={`inline-block size-3 rounded-full ${KIND_MARK[kind]}`} />
}

/** Everything a stop shows, in words. */
function stopInWords(p: TimelinePoint): string {
  return [
    p.label,
    consoleDate(p.at),
    KIND_WORDS[stopKind(p)],
    p.score != null ? `${typicalScore(p.score)}/10` : 'no score',
    stopFixWords(p),
    p.improved_screens > 0 ? `${p.improved_screens} improved ${pointSpan(p.kind)}` : null,
    p.cost_usd != null ? `${formatCost(p.cost_usd)} AI cost` : null,
  ].filter(Boolean).join(', ')
}

/** Pixels: the score's room over the line, the line, the bars' room under it, two lines of words. */
const TOP = 20
const GROUND = 124
const BARS = 44
const WORDS = GROUND + BARS + 10
const HEIGHT = WORDS + 40
/** Room at both ends, so the first and the last name stay whole. */
const PAD = 44
/** Two stops never come closer than this, and a finger can still pick each. */
const GAP = 36
/** The width a stop's name needs. */
const NAME = 84

const heightOf = (score: number) => GROUND - (Math.min(10, Math.max(0, score)) / 10) * (GROUND - TOP)

export function TimelineRail({ points, selected, onSelect }: { points: TimelinePoint[]; selected: number; onSelect: (i: number) => void }) {
  const frame = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(960)
  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    // Less the frame's own padding (px-1): 8 px too wide, it scrolled and cut the scale at the left.
    const read = () => { if (el.clientWidth > 0) setSeen(el.clientWidth - 8) }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(read)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const width = Math.max(seen, 2 * PAD + (points.length - 1) * GAP)
  const { x, order, gap } = stopPlaces(points, width, PAD, GAP)
  const at = x[selected]
  useEffect(() => {
    // Only the picture moves. scrollIntoView also moved the page: on a phone it opened scrolled down to here.
    if (at == null) return
    frame.current?.scrollTo?.({ left: at - frame.current.clientWidth / 2, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [at])
  if (!points.length) return null

  const place = order.indexOf(selected)
  const move = (key: string) => {
    const to = key === 'ArrowLeft' ? place - 1 : key === 'ArrowRight' ? place + 1 : key === 'Home' ? 0 : key === 'End' ? order.length - 1 : null
    if (to == null) return false
    const next = order[Math.min(order.length - 1, Math.max(0, to))]!
    onSelect(next)
    frame.current?.querySelector<HTMLElement>(`[data-rail-index="${next}"] button`)?.focus({ preventScroll: true })
    return true
  }

  // Names where there is room: the picked stop first, then from the newest back.
  const named = new Set<number>()
  for (const i of [selected, ...[...order].reverse()]) if (points[i] && [...named].every((j) => j === i || Math.abs(x[i]! - x[j]!) >= NAME)) named.add(i)

  const scored = order.filter((i) => points[i]!.score != null)
  const most = Math.max(1, ...points.map((p) => p.reports_closed ?? 0))
  const bar = (n: number) => Math.max(4, (n / most) * BARS)
  const kinds = [...new Set(points.map(stopKind))].filter((k) => LEGEND[k])
  const unread = points.some((p) => p.reports_closed == null)

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div ref={frame} className="relative -mx-1 overflow-x-auto px-1" data-testid="timeline-picture">
        <div className="relative" style={{ width, height: HEIGHT }}>
          <svg aria-hidden="true" width={width} height={HEIGHT} className="absolute inset-0">
            {[10, 5].map((n) => (
              <g key={n}>
                <line x1={20} x2={width} y1={heightOf(n)} y2={heightOf(n)} className="stroke-rule-subtle" />
                <text x={0} y={heightOf(n) + 4} className="fill-fg-secondary text-xs tabular-nums">{n}</text>
              </g>
            ))}
            {points[selected] ? <rect x={at! - Math.min(NAME, gap) / 2} y={0} width={Math.min(NAME, gap)} height={WORDS - 4} className="fill-surface-overlay" /> : null}
            <line x1={0} x2={width} y1={GROUND} y2={GROUND} className="stroke-fg-secondary" strokeWidth={1.5} />
            {points.map((p, i) => (p.reports_closed ? <rect key={p.id} x={x[i]! - 5} y={GROUND + 1} width={10} height={bar(p.reports_closed)} className={i === selected ? 'fill-fg' : 'fill-fg-faint'} data-bugs={p.reports_closed} /> : null))}
            {scored.length > 1 ? <polyline points={scored.map((i) => `${x[i]},${heightOf(points[i]!.score!)}`).join(' ')} fill="none" strokeWidth={2} strokeLinejoin="round" className="stroke-fg" data-testid="timeline-score" /> : null}
            {scored.map((i) => <circle key={points[i]!.id} cx={x[i]} cy={heightOf(points[i]!.score!)} r={i === selected ? 5 : 3} className="fill-fg" />)}
          </svg>
          <ol aria-label="Releases and runs, oldest first">
            {order.map((i) => {
              const p = points[i]!
              const on = i === selected
              const showName = named.has(i)
              const day = consoleDate(p.at)
              return (
                <li key={p.id} data-rail-index={i}>
                  <button
                    type="button"
                    aria-current={on ? 'step' : undefined}
                    tabIndex={on ? 0 : -1}
                    title={stopInWords(p)}
                    onClick={() => onSelect(i)}
                    onKeyDown={(e) => {
                      if (move(e.key)) e.preventDefault()
                    }}
                    className="absolute top-0 rounded-xs hover:bg-surface-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
                    style={{ left: x[i]! - Math.min(NAME, gap) / 2, width: Math.min(NAME, gap), height: WORDS - 4 }}
                  >
                    <span className="sr-only">{stopInWords(p)}</span>
                  </button>
                  <span className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2" style={{ left: x[i], top: GROUND }}><StopMark kind={stopKind(p)} /></span>
                  {showName ? (
                    <span aria-hidden="true" className="pointer-events-none absolute flex w-20 -translate-x-1/2 flex-col items-center text-xs" style={{ left: x[i], top: WORDS }}>
                      <span className={`max-w-full truncate ${on ? 'font-semibold text-fg' : 'font-medium text-fg-secondary'}`}>{p.kind === 'run' ? day : p.label}</span>
                      {p.kind === 'run' ? null : <span className="whitespace-nowrap text-fg-secondary">{day}</span>}
                    </span>
                  ) : null}
                  {showName && p.score != null ? <span aria-hidden="true" className="pointer-events-none absolute -translate-x-1/2 text-xs font-semibold tabular-nums text-fg" style={{ left: x[i], top: heightOf(p.score) - 22 }}>{typicalScore(p.score)}</span> : null}
                  {showName && p.reports_closed ? <span aria-hidden="true" className="pointer-events-none absolute translate-x-2 text-xs font-semibold tabular-nums text-fg" style={{ left: x[i], top: GROUND + 6 }}>{p.reports_closed}</span> : null}
                </li>
              )
            })}
          </ol>
        </div>
      </div>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-secondary">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="w-4 border-t-2 border-fg" />Score of a typical screen, out of 10</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-3 w-2 bg-fg-faint" />{unread ? 'Bugs with a fix (not read for every stop)' : 'Bugs with a fix'}</span>
        {kinds.map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5"><StopMark kind={k} />{LEGEND[k]}</span>
        ))}
      </p>
    </div>
  )
}
