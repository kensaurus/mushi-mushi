/**
 * FILE: apps/admin/src/components/screens/ScreensMap.tsx
 * PURPOSE: Every screen of one run, laid out by section like a site map
 *          (Home, Practice, Chat…), each a picture with its score. Clicking
 *          one opens it beside Claude's review of it: the picture and what
 *          is wrong with it are read together, never on two tabs (NN/g).
 *          A screen that is the same as another is shown greyed and not
 *          counted. Problems read "N serious, M other" on the tile, the
 *          card and the panel alike (serious = high impact seen on screen).
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge } from '../ui'
import { groupScreens, sectionLabel } from '../../lib/screens'
import { causeIsSerious, problemsLabel, scoreTone, screenDimensions, screenProblems, UX_DIMENSION_LABEL, type UxScorecardRow } from '../../lib/uxScorecard'

export interface MapScreen {
  key: string
  label: string
  url: string | null
  row: UxScorecardRow | null
  /** The page did not finish loading (the server's unscored[].notLoaded): shown, never scored or counted. */
  notLoaded?: boolean
}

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
                  <ScreenTile screen={s} sameAsLabel={labelOf(screens, s.row?.sameAs)} active={s.key === focusKey} onClick={() => onFocus(s.key === focusKey ? null : s.key)} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {focused ? <ScreenReview screen={focused} sameAsLabel={labelOf(screens, focused.row?.sameAs)} onClose={() => onFocus(null)} /> : null}
    </div>
  )
}

/** The label of the screen a duplicate is the same as. */
function labelOf(screens: readonly MapScreen[], key: string | null | undefined): string | null {
  if (!key) return null
  return screens.find((s) => s.key === key)?.label ?? key
}

function ScreenTile({ screen, sameAsLabel, active, onClick }: { screen: MapScreen; sameAsLabel: string | null; active: boolean; onClick: () => void }) {
  // A page that did not finish loading is shown, never scored or counted (batch 4).
  const notReady = screen.notLoaded === true
  const score = sameAsLabel || notReady ? null : (screen.row?.overall ?? null)
  const problems = screen.row && !sameAsLabel && !notReady ? screenProblems(screen.row) : { serious: 0, other: 0 }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={screen.key}
      className={`group flex w-full flex-col overflow-hidden rounded-md border bg-surface text-left transition-colors ${active ? 'border-brand ring-2 ring-brand/40' : 'border-edge-subtle hover:border-edge'} ${sameAsLabel ? 'opacity-50' : ''}`}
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
        {notReady ? (
          <span className="shrink-0 text-2xs text-fg-muted">Did not finish loading</span>
        ) : sameAsLabel ? (
          <span className="shrink-0 text-2xs text-fg-muted">Same as {sameAsLabel}</span>
        ) : problems.serious > 0 ? (
          <span className="shrink-0 text-2xs font-semibold text-danger">{problems.serious} serious</span>
        ) : problems.other > 0 ? (
          <span className="shrink-0 text-2xs text-fg-muted">{problems.other} other</span>
        ) : null}
      </span>
    </button>
  )
}

function ScreenReview({ screen, sameAsLabel, onClose }: { screen: MapScreen; sameAsLabel: string | null; onClose: () => void }) {
  const [full, setFull] = useState(false)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    setFull(false)
    // Opened from "Fix these first" above the map: bring the review into view.
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [screen.key])
  // Serious first (high impact seen on the screen), then by impact.
  const issues = [...(screen.row?.issues ?? [])].sort((a, b) => Number(isSerious(b)) - Number(isSerious(a)) || rank(a.severity) - rank(b.severity))
  const counts = screen.row ? screenProblems(screen.row) : { serious: 0, other: 0 }
  const leftOut = (screen.row?.notCounted ?? []).map((d) => UX_DIMENSION_LABEL[d])
  const notReady = screen.notLoaded === true
  // The score per part of the rubric, so "4/10" says where the points went (live walk 2026-12-01).
  const dimensions = screen.row && !notReady ? screenDimensions(screen.row).filter((d) => d.score != null) : []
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
          {notReady ? (
            <p className="text-xs text-fg-muted" data-testid="screen-not-ready">This page did not finish loading when its picture was taken, so it has no score and is not counted in the numbers above.</p>
          ) : screen.row ? (
            <>
              {sameAsLabel ? <p className="mb-2 text-xs text-fg-muted">Same as {sameAsLabel}, so it is not counted in the numbers above.</p> : null}
              <p className="mb-2 flex items-center gap-2 text-xs text-fg-muted">
                <Badge tone={scoreTone(screen.row.overall)}>{screen.row.overall}/10</Badge>
                {problemsLabel(counts) ?? 'Claude found nothing to fix here.'}
              </p>
              {dimensions.length ? (
                <dl className="mb-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-2xs" aria-label="Score by part" data-testid="screen-dimensions">
                  {dimensions.map((d) => (
                    <div key={d.dimension} className="flex items-center justify-between gap-2" title={d.why ?? undefined}>
                      <dt className="text-fg-secondary">{d.label}</dt>
                      <dd className={`font-semibold tabular-nums ${d.score! <= 4 ? 'text-danger' : d.score! <= 6 ? 'text-warn' : 'text-fg'}`}>{d.score}/10</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {/* Why the weakest parts lost points, in the reviewer's own line. */}
              {dimensions.some((d) => d.score! <= 6 && d.why) ? (
                <ul className="mb-2 flex flex-col gap-0.5 text-2xs text-fg-secondary" data-testid="screen-dimension-why">
                  {dimensions
                    .filter((d) => d.score! <= 6 && d.why)
                    .map((d) => (
                      <li key={d.dimension}>
                        <span className="font-semibold text-fg">{d.label}:</span> {d.why}
                      </li>
                    ))}
                </ul>
              ) : null}
              {leftOut.length ? <p className="mb-2 text-2xs text-fg-muted">Not measured on this screen, so left out of its score: {leftOut.join(', ').toLowerCase()}.</p> : null}
              <ol className="flex flex-col gap-2">
                {issues.map((i, n) => (
                  <li key={n} className="rounded-sm border border-edge-subtle p-2">
                    <p className="flex items-start gap-1.5 text-xs font-semibold text-fg">
                      <Badge tone={isSerious(i) ? 'danger' : 'neutral'}>{isSerious(i) ? 'Serious' : 'Other'}</Badge>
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

/** The server marks each issue with its cause's verdict (batch 4); the same rule otherwise. */
function isSerious(i: { serious?: boolean; severity: 'high' | 'medium' | 'low'; evidenceSeen: boolean }): boolean {
  return causeIsSerious(i)
}

function rank(s: 'high' | 'medium' | 'low'): number {
  return s === 'high' ? 0 : s === 'medium' ? 1 : 2
}
