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
 *          ADR 0081 (owner 2026-12-02: "not minimally dense"): one row per
 *          cause. Line one: Show more, the severity dot, the title, then
 *          Confirm / Not a problem / Make it a bug as small buttons and "Copy
 *          its address" under More. Line two: the fix, cut to one line until
 *          the row is opened, and the screens it was seen on.
 *
 *          Owner's re-check 2026-12-01: each cause takes a verdict (Confirm,
 *          Not a problem, Make it a bug; R5), and one marked "not a problem"
 *          is shown greyed at the end with its date, never counted. A cause
 *          where screens disagree says so: it lists the screens it compares,
 *          not screens it was "seen on" (R15). `?finding=<key>` opens a cause.
 *
 *          Owner 2026-12-04 ("why are all the screens still so low score?"):
 *          a cause whose bug's fix shipped after the check is listed apart,
 *          "Fixed since this check: check again to confirm", with its PR, and
 *          not counted; it no longer reads as an open serious problem.
 */

import { useEffect, useRef, useState } from 'react'
import { Badge, Card } from '../ui'
import { DOT_TONE } from '../../lib/chipTone'
import { causeCounted, causeDismissed, causeFixedSince, causeIsSerious, causeScreenList, splitCauseTitle, type UxScorecardCause, type UxScorecardRow } from '../../lib/uxScorecard'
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
  verdicts?: Verdicts | null
  /** `?finding=<key>`: the cause to open and scroll to. */
  focusFinding?: string | null
}) {
  const checkedAt = verdicts?.checkedAt ?? null
  const live = causes.filter((c) => causeCounted(c, checkedAt))
  const fixed = causes.filter((c) => !causeDismissed(c) && causeFixedSince(c, checkedAt))
  const setAside = causes.filter(causeDismissed)
  // A linked finding is always on screen, even past the first five.
  const linkedAt = focusFinding ? live.findIndex((c) => c.patternKey === focusFinding) : -1
  const [all, setAll] = useState(linkedAt >= FIRST)
  if (!causes.length && filter === 'all') return null
  const shown = all ? live : live.slice(0, FIRST)
  return (
    <Card className="px-4 py-3 sm:px-5" data-testid="screens-causes">
      <section aria-label={HEADING[filter]}>
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h2 className="flex items-baseline gap-2 text-base font-semibold text-fg">
              {HEADING[filter]}
              <span className="text-sm font-normal text-fg-muted tabular-nums">{live.length}</span>
            </h2>
            <p className="text-xs text-fg-secondary">{SUBHEADING[filter]}</p>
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
          <p className="text-sm text-fg-muted">{fixed.length ? 'None left open: the rest were fixed since this check, or marked not a problem.' : setAside.length ? 'None left: every one is marked not a problem.' : 'None in this check.'}</p>
        )}
        {live.length > FIRST ? (
          <button
            type="button"
            // At least 40 px tall: a phone tap target.
            className="mt-2 inline-flex min-h-10 items-center text-sm font-medium text-brand hover:underline" onClick={() => setAll((v) => !v)} data-testid="screens-causes-all">
            {all ? `Show the first ${FIRST}` : `Show all ${live.length}`}
          </button>
        ) : null}
        {fixed.length ? (
          <details className="mt-3 border-t border-edge-subtle pt-3" open={fixed.some((c) => c.patternKey === focusFinding)} data-testid="screens-causes-fixed">
            <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm font-medium text-fg-secondary max-sm:min-h-10">
              Fixed since this check ({fixed.length}): check again to confirm
            </summary>
            <ol className="mt-2 flex flex-col divide-y divide-edge-subtle">
              {fixed.map((c) => (
                <CauseRow key={c.patternKey} cause={c} rows={rows} onOpenScreen={onOpenScreen} verdicts={verdicts ?? null} focused={c.patternKey === focusFinding} fixed />
              ))}
            </ol>
          </details>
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

/** "Seen on 6 screens": a link-weight button at the end of the fix line, 32 px tall without growing it. */
const SEEN_ON =
  '-my-1.5 inline-flex min-h-8 max-w-56 shrink-0 items-center rounded-md px-1.5 text-xs font-medium text-link hover:bg-surface-overlay hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:my-0 max-sm:min-h-10'

function CauseRow({
  cause: c,
  rows,
  onOpenScreen,
  verdicts,
  focused,
  fixed = false,
}: {
  cause: UxScorecardCause
  rows: ScreensCausesRows
  onOpenScreen: (key: string) => void
  verdicts: Verdicts | null
  focused: boolean
  /** Its fix shipped since the check: an OK mark, not a red one. */
  fixed?: boolean
}) {
  const [more, setMore] = useState(focused)
  const [listOpen, setListOpen] = useState(false)
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focused])
  const screens = causeScreenList(c, rows)
  const serious = causeIsSerious(c) && !fixed
  const disagree = c.kind === 'contradiction'
  const { short, detail } = splitCauseTitle(c.title)
  const id = `cause-${c.patternKey.replace(/[^a-z0-9_-]/gi, '-')}`
  // Line two and the opened parts start under the title: the toggle (32 px), the dot (10 px) and their gaps.
  const indent = 'sm:pl-12'
  return (
    <li ref={ref} id={id} className={`flex flex-col gap-0.5 py-1.5 ${focused ? 'rounded-md ring-2 ring-brand/40' : ''}`} data-testid="screens-cause" data-finding={c.patternKey}>
      {/* The title never pushes the buttons off the line (basis-40); on a phone they wrap under it. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button
          type="button"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:size-10"
          aria-expanded={more}
          aria-controls={`${id}-fix`}
          aria-label={more ? `Show less: ${short}` : `Show more: ${short}`}
          title={more ? 'Show less' : 'Show more'}
          onClick={() => setMore((v) => !v)}
        >
          <span aria-hidden="true" className={`inline-block motion-safe:transition-transform ${more ? 'rotate-90' : ''}`}>
            ▸
          </span>
        </button>
        <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${fixed ? DOT_TONE.ok : serious ? DOT_TONE.danger : DOT_TONE.neutral}`} />
        <p className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-sm font-semibold text-fg">
          <span className="sr-only">{fixed ? 'Fixed since this check: ' : serious ? 'Serious: ' : 'Other: '}</span>
          {/* One line from sm up (whole on hover); two on a phone, where one line is a few words. */}
          <span className="min-w-0 wrap-break-word max-sm:line-clamp-2 sm:truncate" title={short}>
            {short}
          </span>
          {disagree ? <Badge className="shrink-0">Screens disagree</Badge> : null}
        </p>
        {verdicts ? <ScreensFindingActions projectId={verdicts.projectId} runId={verdicts.runId} cause={c} onChanged={verdicts.onChanged} checkedAt={verdicts.checkedAt ?? null} compact /> : null}
      </div>
      {c.mark && causeDismissed(c) ? <p className={`${indent} text-xs text-fg-muted`}>{markLine(c.mark)}</p> : null}
      {/* Line two: the fix, then where it was seen (the title keeps line one's room). */}
      <div className={`${indent} flex min-w-0 flex-wrap items-start gap-x-3 sm:flex-nowrap`}>
        <p className={`min-w-0 flex-1 wrap-break-word text-sm text-fg-secondary max-sm:basis-full ${more ? 'max-w-reading' : 'line-clamp-1'}`} id={`${id}-fix`}>
          <span className="font-medium text-fg">Fix: </span>
          {c.fix}
        </p>
        {screens.length === 1 ? (
          <button type="button" className={SEEN_ON} title={screens[0]!.label} onClick={() => onOpenScreen(screens[0]!.key)}>
            <span className="truncate">
              {disagree ? 'On' : 'Seen on'} {screens[0]!.label}
            </span>
          </button>
        ) : screens.length > 1 ? (
          <button type="button" className={SEEN_ON} aria-expanded={listOpen} onClick={() => setListOpen((v) => !v)}>
            {disagree ? `Compares ${screens.length} screens` : `Seen on ${screens.length} screens`}
          </button>
        ) : null}
      </div>
      {more ? (
        <div className={`${indent} mt-1 flex max-w-reading flex-col gap-1.5 text-sm text-fg-secondary`} id={`${id}-more`}>
          {c.problem ? (
            <p>
              <span className="font-medium text-fg">What is wrong: </span>
              {c.problem}
            </p>
          ) : null}
          {detail ? <p className="text-xs text-fg-muted">Where: {detail}</p> : null}
        </div>
      ) : null}
      {listOpen && disagree ? (
        <p className={`${indent} text-xs text-fg-muted`}>These screens say different things about the same subject. The problem may show on only one of them.</p>
      ) : null}
      {listOpen ? (
        <ul className={`${indent} flex flex-wrap gap-1.5 pt-1`} aria-label={`${disagree ? 'Screens compared' : 'Screens with'}: ${short}`} data-testid="screens-cause-screens">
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

/** Where a verdict is saved, and when the check shown started (a fix after it is "fixed since this check"). */
type Verdicts = { projectId: string; runId: string; onChanged: () => void; checkedAt?: string | null }
