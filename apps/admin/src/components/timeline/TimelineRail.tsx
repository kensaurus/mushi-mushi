/**
 * FILE: apps/admin/src/components/timeline/TimelineRail.tsx
 * PURPOSE: The Timeline's horizontal rail (ADR 0072): one stop per release
 *          (or per UX run when the app has no releases), oldest on the left.
 *          Each stop shows what it closed, improved and cost. Pick a stop by
 *          clicking it, scrubbing the range under the rail, or the arrow keys
 *          on either; the rail keeps the picked stop in view.
 *
 *          Motion: the picked stop lifts with a transform only, and nothing
 *          moves under prefers-reduced-motion.
 */

import { useEffect, useRef } from 'react'
import { formatRelative } from '../ui/metrics'
import { formatCost, pointTone, type TimelinePoint } from '../../lib/timeline'

const DOT_TONE: Record<string, string> = {
  ok: 'bg-ok',
  info: 'bg-info',
  danger: 'bg-danger',
  brand: 'bg-brand',
  neutral: 'bg-fg-muted',
}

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

export function TimelineRail({ points, selected, onSelect }: { points: TimelinePoint[]; selected: number; onSelect: (i: number) => void }) {
  const listRef = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-rail-index="${selected}"]`)
    const rail = listRef.current?.parentElement
    if (!el || !rail?.scrollBy) return
    // Only the rail moves. scrollIntoView also moved the page: on a phone it opened scrolled down to here.
    const [stop, box] = [el.getBoundingClientRect(), rail.getBoundingClientRect()]
    rail.scrollBy({ left: stop.left + stop.width / 2 - (box.left + box.width / 2), behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [selected])
  if (!points.length) return null
  const move = (key: string) => {
    if (key === 'ArrowLeft') onSelect(Math.max(0, selected - 1))
    else if (key === 'ArrowRight') onSelect(Math.min(points.length - 1, selected + 1))
    else if (key === 'Home') onSelect(0)
    else if (key === 'End') onSelect(points.length - 1)
    else return false
    return true
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="relative overflow-x-auto pb-1">
        {/* The line the stops sit on. */}
        <div aria-hidden className="absolute left-4 right-4 top-5.5 h-px bg-edge" />
        <ol ref={listRef} aria-label="Releases and runs, oldest first" className="relative flex min-w-full gap-2 px-1">
          {points.map((p, i) => {
            const on = i === selected
            const tone = pointTone(p)
            return (
              <li key={p.id} data-rail-index={i} className="shrink-0">
                <button
                  type="button"
                  aria-current={on ? 'step' : undefined}
                  tabIndex={on ? 0 : -1}
                  onClick={() => onSelect(i)}
                  onKeyDown={(e) => {
                    if (move(e.key)) e.preventDefault()
                  }}
                  className={`flex w-36 flex-col items-start gap-1 rounded-md border px-2.5 pb-2 pt-1.5 text-left motion-safe:transition-transform motion-safe:duration-200 ${
                    on ? 'border-edge bg-surface-overlay' : 'border-transparent hover:bg-surface-hover'
                  }`}
                >
                  <span aria-hidden className={`mb-1 h-3 w-3 rounded-full ring-4 ring-surface-raised ${DOT_TONE[tone] ?? 'bg-fg-muted'}`} />
                  <span className="w-full truncate text-xs font-semibold text-fg">{p.label}</span>
                  <span className="text-2xs text-fg-muted">{formatRelative(p.at)}</span>
                  <span className="flex flex-wrap gap-x-2 text-2xs text-fg-secondary">
                    {/* Each count says its period (#11: "21 improved" sat beside "0 improved, 30 days"). */}
                    {stopFixWords(p) && <span>{stopFixWords(p)}</span>}
                    {p.improved_screens > 0 && <span>{p.improved_screens} improved {pointSpan(p.kind)}</span>}
                    {p.score != null && <span>{p.score}/10</span>}
                    {p.cost_usd != null && <span>{formatCost(p.cost_usd)}</span>}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </div>
      {points.length > 1 && (
        <input
          type="range"
          min={0}
          max={points.length - 1}
          step={1}
          value={selected}
          onChange={(e) => onSelect(Number(e.target.value))}
          aria-label="Scrub through releases and runs"
          aria-valuetext={`${points[selected]?.label ?? ''}, ${selected + 1} of ${points.length}`}
          className="w-full accent-brand"
        />
      )}
    </div>
  )
}
