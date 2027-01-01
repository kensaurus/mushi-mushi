/**
 * FILE: apps/admin/src/components/guide/StepLine.tsx
 * PURPOSE: The way of a bug in one line, on every page of the five steps (ADR 0176): "3 open bugs → 0 being
 *          fixed → 8 live, not tried yet → 0 confirmed". Home's own four numbers (lib/bugCounts), read with the
 *          menu's "Needs you". The one you are on is dark; each opens the bugs it counts.
 */

import { Link, useLocation } from 'react-router-dom'
import { WAY, wayHere, type BugCounts } from '../../lib/bugCounts'
import { JOURNEY_STEPS, navParentOf, type JourneyStepId } from '../../lib/navRegistry'
import { notedPage } from '../../lib/pageNotes'

/** The step this page belongs to; null where the line does not stand. */
export function useStepHere(): JourneyStepId | null {
  const { pathname, search } = useLocation()
  const entry = notedPage(pathname, search)
  const step = entry ? navParentOf(entry) : null
  return JOURNEY_STEPS.find((s) => s === step) ?? null
}

export function StepLine({ way, appName = null }: {
  /** Null: still counting. */
  way: BugCounts | null
  /** Said where the page shows every app: the numbers are of this one. */
  appName?: string | null
}) {
  const { pathname, search } = useLocation()
  const here = wayHere(pathname, search, useStepHere())
  // The line keeps its place while it counts, so the page under it does not drop.
  if (!way) return <div className="min-h-6 text-sm" data-testid="step-line" aria-busy="true" />
  if (WAY.every(({ id }) => way[id] === null)) return <p className="min-h-6 text-sm text-fg-secondary" data-testid="step-line">Your bugs could not be counted just now.</p>
  return (
    <nav aria-label="Where your bugs are" className="min-h-6 text-sm leading-snug" data-testid="step-line">
      <ol className="step-line">
        {appName ? <li className="font-medium text-fg">{appName}:</li> : null}
        {WAY.map(({ id, step, href, words, title }, i) => {
          const n = way[id]
          return (
            <li key={id} data-menu-step={step} data-way={id}>
              <Link to={href} aria-current={here === id ? 'step' : undefined} title={n !== null && way.days ? title?.(way.days) : undefined} className="step-line-link">
                <span aria-hidden="true" className="step-line-dot" />
                <span>
                  {n === null ? null : <b className="tabular-nums">{n}</b>} {words(n)}{id === 'live' ? <span className="max-sm:sr-only"> yet</span> : null}{n === null ? ': not counted' : null}
                  {id === 'confirmed' && n !== null && way.days ? <span>, <span className="max-sm:sr-only">last </span>{way.days} days</span> : null}
                </span>
              </Link>
              {i < WAY.length - 1 ? <span aria-hidden="true" className="step-line-next">→</span> : null}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
