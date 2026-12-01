/**
 * FILE: apps/admin/src/components/screens/ScreensCauses.tsx
 * PURPOSE: "Fix these first" on Screens: the check's causes in the server's
 *          order, five at a time with "Show all N". Each says the screens it
 *          was seen on, and "Seen on 6 screens" opens the list of those six,
 *          each one a link to that screen beside its review (live walk
 *          2026-12-01: it opened one screen; "On many screens 14" listed
 *          five). The Serious and On many screens tiles open this list
 *          filtered, so a tile counts exactly what the list shows.
 *
 *          ADR 0078 (owner 2026-12-01: "a wall of run-on sentences"): each
 *          cause is one row you can scan: a severity dot, a short bold title,
 *          the fix on one line. The technical name, the whole problem and the
 *          whole fix sit behind "Show more".
 *
 *          Owner's re-check 2026-12-01: each cause takes a verdict (Confirm,
 *          Not a problem, Make it a bug; R5), and one marked "not a problem"
 *          is shown greyed at the end with its date, never counted. A cause
 *          where screens disagree says so: it lists the screens it compares,
 *          not screens it was "seen on" (R15). `?finding=<key>` opens a cause.
 */

import { useEffect, useRef, useState } from 'react'
import { Btn, Card } from '../ui'
import { DOT_TONE } from '../../lib/chipTone'
import { causeDismissed, causeIsSerious, causeScreenList, splitCauseTitle, type UxScorecardCause, type UxScorecardRow } from '../../lib/uxScorecard'
import { markLine, ScreensFindingActions } from './ScreensFindingActions'

export type CauseFilter = 'all' | 'serious' | 'many'

const FIRST = 5

const HEADING: Record<CauseFilter, string> = {
  all: 'Fix these first',
  serious: 'Serious problems',
  many: 'Problems on many screens',
}

const SUBHEADING: Record<CauseFilter, string> = {
  all: 'The problems worth the most, worst first. Each fix helps every screen it is seen on.',
  serious: 'High impact, and seen on the screen itself.',
  many: 'Problems seen on two or more screens: one fix clears them all.',
}

export function ScreensCauses({
  causes,
  rows,
  filter,
  onFilter,
  onOpenScreen,
  verdicts,
  focusFinding = null,
}: {
  /** Already filtered by the page, in the server's order. Causes marked "not a problem" are listed after the rest, greyed. */
  causes: readonly UxScorecardCause[]
  rows: ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>>
  filter: CauseFilter
  onFilter: (f: CauseFilter) => void
  onOpenScreen: (key: string) => void
  /** Where a verdict is saved: the app, the check shown, and what to do after. Absent: no verdict buttons. */
  verdicts?: { projectId: string; runId: string; onChanged: () => void } | null
  /** `?finding=<key>`: the cause to open and scroll to. */
  focusFinding?: string | null
}) {
  const live = causes.filter((c) => !causeDismissed(c))
  const setAside = causes.filter(causeDismissed)
  // A linked finding is always on screen, even past the first five.
  const linkedAt = focusFinding ? live.findIndex((c) => c.patternKey === focusFinding) : -1
  const [all, setAll] = useState(linkedAt >= FIRST)
  if (!causes.length && filter === 'all') return null
  const shown = all ? live : live.slice(0, FIRST)
  return (
    <Card className="p-4 sm:p-5" data-testid="screens-causes">
      <section aria-label={HEADING[filter]}>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <h2 className="flex items-baseline gap-2 text-base font-semibold text-fg">
              {HEADING[filter]}
              <span className="text-sm font-normal text-fg-muted tabular-nums">{live.length}</span>
            </h2>
            <p className="mt-0.5 max-w-reading text-sm text-fg-secondary">{SUBHEADING[filter]}</p>
          </div>
          {filter !== 'all' ? (
            <button type="button" className="inline-flex min-h-10 items-center text-sm font-medium text-brand hover:underline" onClick={() => onFilter('all')}>
              Show every problem
            </button>
          ) : null}
        </div>
        {live.length ? (
          <ol className="flex flex-col divide-y divide-edge-subtle">
            {shown.map((c) => (
              <CauseRow key={c.patternKey} cause={c} rows={rows} onOpenScreen={onOpenScreen} verdicts={verdicts ?? null} focused={c.patternKey === focusFinding} />
            ))}
          </ol>
        ) : (
          <p className="text-sm text-fg-muted">{setAside.length ? 'None left: every one is marked not a problem.' : 'None in this check.'}</p>
        )}
        {live.length > FIRST ? (
          <button
            type="button"
            // At least 40 px tall: a phone tap target.
            className="mt-2 inline-flex min-h-10 items-center text-sm font-medium text-brand hover:underline" onClick={() => setAll((v) => !v)} data-testid="screens-causes-all">
            {all ? `Show the first ${FIRST}` : `Show all ${live.length}`}
          </button>
        ) : null}
        {setAside.length ? (
          <details className="mt-3 border-t border-edge-subtle pt-3" open={setAside.some((c) => c.patternKey === focusFinding)} data-testid="screens-causes-set-aside">
            <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm font-medium text-fg-secondary max-sm:min-h-10">
              Marked not a problem ({setAside.length}), not counted
            </summary>
            <ol className="mt-2 flex flex-col divide-y divide-edge-subtle opacity-60">
              {setAside.map((c) => (
                <CauseRow key={c.patternKey} cause={c} rows={rows} onOpenScreen={onOpenScreen} verdicts={verdicts ?? null} focused={c.patternKey === focusFinding} />
              ))}
            </ol>
          </details>
        ) : null}
      </section>
    </Card>
  )
}

function CauseRow({
  cause: c,
  rows,
  onOpenScreen,
  verdicts,
  focused,
}: {
  cause: UxScorecardCause
  rows: ScreensCausesRows
  onOpenScreen: (key: string) => void
  verdicts: { projectId: string; runId: string; onChanged: () => void } | null
  focused: boolean
}) {
  const [more, setMore] = useState(focused)
  const [listOpen, setListOpen] = useState(false)
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focused])
  const screens = causeScreenList(c, rows)
  const serious = causeIsSerious(c)
  const disagree = c.kind === 'contradiction'
  const { short, detail } = splitCauseTitle(c.title)
  const id = `cause-${c.patternKey.replace(/[^a-z0-9_-]/gi, '-')}`
  return (
    <li ref={ref} id={id} className={`flex flex-col gap-2 py-3 first:pt-0 last:pb-0 ${focused ? 'rounded-md ring-2 ring-brand/40' : ''}`} data-testid="screens-cause" data-finding={c.patternKey}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 sm:flex-nowrap">
        <span aria-hidden="true" className={`mt-1.5 size-2.5 shrink-0 rounded-full ${serious ? DOT_TONE.danger : DOT_TONE.neutral}`} />
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-sm font-semibold text-fg">
            <span className="sr-only">{serious ? 'Serious: ' : 'Other: '}</span>
            {short}
            {disagree ? <span className="ml-2 rounded-xs bg-surface-overlay px-1.5 py-0.5 text-2xs font-medium text-fg-secondary">Screens disagree</span> : null}
          </p>
          {c.mark && causeDismissed(c) ? <p className="text-xs text-fg-muted">{markLine(c.mark)}</p> : null}
          <p className={`mt-0.5 text-sm text-fg-secondary ${more ? 'max-w-reading' : 'line-clamp-1'}`} id={`${id}-fix`}>
            <span className="font-medium text-fg">Fix: </span>
            {c.fix}
          </p>
          {more ? (
            <div className="mt-2 flex max-w-reading flex-col gap-1.5 text-sm text-fg-secondary" id={`${id}-more`}>
              {c.problem ? (
                <p>
                  <span className="font-medium text-fg">What is wrong: </span>
                  {c.problem}
                </p>
              ) : null}
              {detail ? <p className="text-xs text-fg-muted">Where: {detail}</p> : null}
            </div>
          ) : null}
          {verdicts ? (
            <div className="mt-2">
              <ScreensFindingActions projectId={verdicts.projectId} runId={verdicts.runId} cause={c} onChanged={verdicts.onChanged} />
            </div>
          ) : null}
        </div>
        {/* The row's actions, side by side: read more, and the screens it was seen on. */}
        <div className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:pl-5">
          <button
            type="button"
            className="inline-flex min-h-7 items-center rounded-md px-2 text-xs font-medium text-brand hover:bg-surface-overlay hover:underline max-sm:min-h-10"
            aria-expanded={more}
            aria-controls={`${id}-fix`}
            onClick={() => setMore((v) => !v)}
          >
            {more ? 'Show less' : 'Show more'}
          </button>
          {screens.length === 1 ? (
            <Btn variant="ghost" size="sm" onClick={() => onOpenScreen(screens[0]!.key)}>
              {disagree ? 'Compares' : 'Seen on'} {screens[0]!.label}
            </Btn>
          ) : screens.length > 1 ? (
            <Btn variant="ghost" size="sm" aria-expanded={listOpen} onClick={() => setListOpen((v) => !v)}>
              {disagree ? `Compares ${screens.length} screens` : `Seen on ${screens.length} screens`}
            </Btn>
          ) : null}
        </div>
      </div>
      {listOpen && disagree ? (
        <p className="ml-5 text-xs text-fg-muted">These screens say different things about the same subject. The problem may show on only one of them.</p>
      ) : null}
      {listOpen ? (
        <ul className="ml-5 flex flex-wrap gap-1.5" aria-label={`${disagree ? 'Screens compared' : 'Screens with'}: ${short}`} data-testid="screens-cause-screens">
          {screens.map((s) => (
            <li key={s.key}>
              <button type="button" className="inline-flex min-h-8 items-center rounded-md border border-edge-subtle bg-surface-raised px-2.5 text-xs font-medium text-fg hover:border-edge hover:bg-surface-hover max-sm:min-h-10" onClick={() => onOpenScreen(s.key)} title={s.key}>
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

type ScreensCausesRows = ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>>
