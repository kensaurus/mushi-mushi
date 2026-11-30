/**
 * FILE: apps/admin/src/components/screens/ScreensMap.tsx
 * PURPOSE: Every screen of one run, laid out by section like a site map
 *          (Home, Practice, Chat…), each a picture with its score. Clicking
 *          one opens it beside Claude's review of it: the picture and what
 *          is wrong with it are read together, never on two tabs (NN/g).
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge } from '../ui'
import { groupScreens, sectionLabel } from '../../lib/screens'
import { scoreTone, type UxScorecardRow } from '../../lib/uxScorecard'

export interface MapScreen {
  key: string
  label: string
  url: string | null
  row: UxScorecardRow | null
}

const SEVERITY_TONE = { high: 'danger', medium: 'warn', low: 'neutral' } as const

export function ScreensMap({ screens, focusKey, onFocus }: { screens: MapScreen[]; focusKey: string | null; onFocus: (key: string | null) => void }) {
  const groups = useMemo(() => groupScreens(screens), [screens])
  const focused = screens.find((s) => s.key === focusKey) ?? null
  return (
    <div className={focused ? 'flex flex-col gap-4 lg:flex-row lg:items-start' : ''}>
      <div className="flex min-w-0 flex-1 flex-col gap-4" data-testid="screens-map">
        {groups.map((g) => (
          <section key={g.section} aria-label={sectionLabel(g.section)}>
            <h3 className="mb-1.5 flex items-baseline gap-2 text-sm font-semibold text-fg">
              {sectionLabel(g.section)}
              <span className="text-2xs font-normal text-fg-muted">{g.items.length} {g.items.length === 1 ? 'screen' : 'screens'}</span>
            </h3>
            <ul className={`grid gap-2 grid-cols-3 sm:grid-cols-4 ${focused ? 'md:grid-cols-4 xl:grid-cols-5' : 'md:grid-cols-6 xl:grid-cols-8'}`}>
              {g.items.map((s) => (
                <li key={s.key}>
                  <ScreenTile screen={s} active={s.key === focusKey} onClick={() => onFocus(s.key === focusKey ? null : s.key)} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {focused ? <ScreenReview screen={focused} onClose={() => onFocus(null)} /> : null}
    </div>
  )
}

function ScreenTile({ screen, active, onClick }: { screen: MapScreen; active: boolean; onClick: () => void }) {
  const score = screen.row?.overall ?? null
  const problems = screen.row?.issues.filter((i) => i.severity !== 'low').length ?? 0
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={screen.key}
      className={`group flex w-full flex-col overflow-hidden rounded-md border bg-surface text-left transition-colors ${active ? 'border-brand ring-2 ring-brand/40' : 'border-edge-subtle hover:border-edge'}`}
    >
      <span className="relative block aspect-[9/16] w-full overflow-hidden bg-surface-overlay">
        {screen.url ? (
          <img src={screen.url} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover object-top" />
        ) : (
          <span className="absolute inset-0 grid place-items-center text-2xs text-fg-muted">No picture</span>
        )}
        {score != null ? (
          <span className="absolute right-1 top-1">
            <Badge tone={scoreTone(score)}>{score}/10</Badge>
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 items-center justify-between gap-1 px-1.5 py-1">
        <span className="truncate text-2xs font-medium text-fg">{screen.label}</span>
        {problems > 0 ? <span className="shrink-0 text-2xs font-semibold text-danger">{problems} to fix</span> : null}
      </span>
    </button>
  )
}

function ScreenReview({ screen, onClose }: { screen: MapScreen; onClose: () => void }) {
  const [full, setFull] = useState(false)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    setFull(false)
    // Opened from "Fix these first" above the map: bring the review into view.
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [screen.key])
  const issues = [...(screen.row?.issues ?? [])].sort((a, b) => rank(a.severity) - rank(b.severity))
  return (
    <aside ref={ref} className="flex min-w-0 flex-col gap-3 rounded-md border border-edge-subtle bg-surface p-3 lg:sticky lg:top-3 lg:w-96 lg:shrink-0 lg:max-h-screen lg:overflow-y-auto" aria-label={`${screen.label}: review`} data-testid="screen-review">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-fg">{screen.label}</h3>
          <p className="truncate font-mono text-2xs text-fg-muted">{screen.key}</p>
        </div>
        <button type="button" onClick={onClose} className="shrink-0 rounded-sm px-2 py-1 text-xs text-fg-muted hover:bg-surface-overlay hover:text-fg" aria-label="Close this screen">
          Close
        </button>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row lg:flex-col">
        {screen.url ? (
          <button type="button" onClick={() => setFull((v) => !v)} className={`block self-start overflow-hidden rounded-sm border border-edge-subtle ${full ? 'w-full' : 'w-36 shrink-0 lg:w-full'}`} aria-label={full ? 'Show smaller' : 'Show full size'}>
            <img src={screen.url} alt={screen.label} className={full ? 'h-auto w-full' : 'h-auto w-full max-h-80 object-cover object-top'} />
          </button>
        ) : null}
        <div className="min-w-0 flex-1">
          {screen.row ? (
            <>
              <p className="mb-2 flex items-center gap-2 text-xs text-fg-muted">
                <Badge tone={scoreTone(screen.row.overall)}>{screen.row.overall}/10</Badge>
                {issues.length === 0 ? 'Claude found nothing to fix here.' : `${issues.length} ${issues.length === 1 ? 'thing' : 'things'} to look at`}
              </p>
              <ol className="flex flex-col gap-2">
                {issues.map((i, n) => (
                  <li key={n} className="rounded-sm border border-edge-subtle p-2">
                    <p className="flex items-start gap-1.5 text-xs font-semibold text-fg">
                      <Badge tone={SEVERITY_TONE[i.severity]}>{i.severity}</Badge>
                      <span className="min-w-0">{i.title}</span>
                    </p>
                    <p className="mt-1 text-xs text-fg-secondary">{i.problem}</p>
                    {i.fix ? <p className="mt-1 text-xs text-fg"><span className="font-semibold">Fix: </span>{i.fix}</p> : null}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <p className="text-xs text-fg-muted">Not reviewed yet.</p>
          )}
        </div>
      </div>
      {screen.url ? (
        <a href={screen.url} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-brand hover:underline">
          Open the picture in a new tab
        </a>
      ) : null}
    </aside>
  )
}

function rank(s: 'high' | 'medium' | 'low'): number {
  return s === 'high' ? 0 : s === 'medium' ? 1 : 2
}
