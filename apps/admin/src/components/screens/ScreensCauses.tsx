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
 *
 *          Beside a pane (ADR 0153) the same problems are one line each (ScreensCauseRows), and the one in
 *          hand is read in the pane (ScreensCausePane). The rows above stay for where one pane fits.
 */

import { useEffect, useState } from 'react'
import type { To } from 'react-router-dom'
import { Badge, Card, InfoHint, ListRow, ListRows, ROW_SUB_CUT } from '../ui'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { PaneGroup, PaneRow } from '../split/PaneList'
import { causeCounted, causeDismissed, causeFixedSince, causeIsSerious, causeScreenList, splitCauseTitle, type UxScorecardCause, type UxScorecardRow } from '../../lib/uxScorecard'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { CauseFilterTabs, type CauseCounts, type CauseFilter } from './CauseFilterTabs'
import { markLine, ScreensFindingActions } from './ScreensFindingActions'

const FIRST = 5
const PHONE = '(max-width: 639px)'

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

/** A problem's sign: the same in the list, beside the list and in its own rows. */
function causeTone(cause: UxScorecardCause, fixed: boolean): SignalTone {
  if (fixed) return 'ok'
  if (causeDismissed(cause)) return 'off'
  return causeIsSerious(cause) ? 'danger' : 'warn'
}

/** What a problem is, in shape and word. One whose fix shipped since asks for a new check (ADR 0139: never "Fixed"). */
export function CauseMark({ cause, fixed }: { cause: UxScorecardCause; fixed: boolean }) {
  const word = fixed ? 'Check again' : causeDismissed(cause) ? 'Not a problem' : causeIsSerious(cause) ? 'Serious' : 'Worth fixing'
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 text-sm text-fg-secondary">
      <StatusGlyph tone={causeTone(cause, fixed)} />
      <span className="truncate">{word}</span>
    </span>
  )
}

/** The list's order: what is open, what was fixed since the check, what was set aside. */
export function causeGroups(causes: readonly UxScorecardCause[], checkedAt: string | null) {
  return {
    live: causes.filter((c) => causeCounted(c, checkedAt)),
    fixed: causes.filter((c) => !causeDismissed(c) && causeFixedSince(c, checkedAt)),
    setAside: causes.filter(causeDismissed),
  }
}

/** The same problems beside a pane: one line each, the one in hand marked. */
export function ScreensCauseRows({ groups, rows, counts, filter, onFilter, current, to, onPick }: {
  groups: ReturnType<typeof causeGroups>
  rows: ScreensCausesRows
  counts: CauseCounts
  filter: CauseFilter
  onFilter: (f: CauseFilter) => void
  /** The problem in the pane; null while the pane shows something else. */
  current: string | null
  to: (key: string) => To
  onPick: (key: string) => void
}) {
  const list = (causes: readonly UxScorecardCause[], label: string, fixed = false) => (
    <ul aria-label={label}>
      {causes.map((c) => {
        const { short } = splitCauseTitle(c.title)
        const n = causeScreenList(c, rows).length
        return (
          <PaneRow
            key={c.patternKey}
            id={c.patternKey}
            data-testid="screens-cause"
            current={current === c.patternKey}
            mark={<CauseMark cause={c} fixed={fixed} />}
            title={short}
            fullTitle={c.title}
            note={c.kind === 'contradiction' ? 'Screens disagree' : c.mark?.verdict === 'confirmed' ? 'Real problem' : c.mark?.verdict === 'bug' ? 'A bug now' : undefined}
            to={to(c.patternKey)}
            end={n > 0 ? `${n} ${n === 1 ? 'screen' : 'screens'}` : <span />}
            onPick={() => onPick(c.patternKey)}
          />
        )
      })}
    </ul>
  )
  const { live, fixed, setAside } = groups
  return (
    <div data-testid="screens-causes">
      <PaneGroup
        title={HEADING[filter]}
        count={live.length}
        after={
          <>
            <InfoHint content={SUBHEADING[filter]} />
            <CauseFilterTabs counts={counts} filter={filter} onFilter={onFilter} />
          </>
        }
      >
        {live.length > 0 ? list(live, HEADING[filter]) : <p className="border-b border-rule-subtle px-4 py-3 text-sm text-fg-secondary">{noneLeft(fixed.length, setAside.length)}</p>}
      </PaneGroup>
      {fixed.length > 0 ? (
        <PaneGroup title="Fixed since this check: check again to confirm" count={fixed.length} data-testid="screens-causes-fixed">
          {list(fixed, 'Fixed since this check', true)}
        </PaneGroup>
      ) : null}
      {setAside.length > 0 ? (
        <PaneGroup title="Marked not a problem, not counted" count={setAside.length} data-testid="screens-causes-set-aside">
          {list(setAside, 'Marked not a problem')}
        </PaneGroup>
      ) : null}
    </div>
  )
}

function noneLeft(fixed: number, setAside: number): string {
  if (fixed) return 'None left open: the rest were fixed since this check, or marked not a problem.'
  return setAside ? 'None left: every one is marked not a problem.' : 'None in this check.'
}

export function ScreensCauses({
  causes,
  rows,
  counts,
  filter,
  onFilter,
  onOpenScreen,
  verdicts,
  focusFinding = null,
}: {
  /** Already filtered by the page, in the server's order. Causes marked "not a problem" are listed after the rest, greyed. */
  causes: readonly UxScorecardCause[]
  rows: ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>>
  counts: CauseCounts
  filter: CauseFilter
  onFilter: (f: CauseFilter) => void
  onOpenScreen: (key: string) => void
  /** Where a verdict is saved: the app, the check shown, and what to do after. Absent: no verdict buttons. */
  verdicts?: Verdicts | null
  /** `?finding=<key>`: the cause to open and scroll to. */
  focusFinding?: string | null
}) {
  const checkedAt = verdicts?.checkedAt ?? null
  const { live, fixed, setAside } = causeGroups(causes, checkedAt)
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
          <CauseFilterTabs counts={counts} filter={filter} onFilter={onFilter} />
        </div>
        {live.length ? (
          <ListRows ordered aria-label={HEADING[filter]}>
            {shown.map((c) => (
              <CauseRow key={c.patternKey} cause={c} rows={rows} onOpenScreen={onOpenScreen} verdicts={verdicts ?? null} focused={c.patternKey === focusFinding} />
            ))}
          </ListRows>
        ) : (
          <p className="text-sm text-fg-muted">{noneLeft(fixed.length, setAside.length)}</p>
        )}
        {live.length > FIRST ? (
          <button
            type="button"
            // At least 40 px tall: a phone tap target.
            className="mt-2 inline-flex min-h-10 items-center text-sm font-medium text-accent-foreground hover:text-accent underline underline-offset-2" onClick={() => setAll((v) => !v)} data-testid="screens-causes-all">
            {all ? `Show the first ${FIRST}` : `Show all ${live.length}`}
          </button>
        ) : null}
        {fixed.length ? (
          <details className="mt-3 border-t border-edge-subtle pt-3" open={fixed.some((c) => c.patternKey === focusFinding)} data-testid="screens-causes-fixed">
            <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm font-medium text-fg-secondary max-sm:min-h-10">
              Fixed since this check ({fixed.length}): check again to confirm
            </summary>
            <ListRows ordered className="mt-2">
              {fixed.map((c) => (
                <CauseRow key={c.patternKey} cause={c} rows={rows} onOpenScreen={onOpenScreen} verdicts={verdicts ?? null} focused={c.patternKey === focusFinding} fixed />
              ))}
            </ListRows>
          </details>
        ) : null}
        {setAside.length ? (
          <details className="mt-3 border-t border-edge-subtle pt-3" open={setAside.some((c) => c.patternKey === focusFinding)} data-testid="screens-causes-set-aside">
            <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm font-medium text-fg-secondary max-sm:min-h-10">
              Marked not a problem ({setAside.length}), not counted
            </summary>
            <ListRows ordered className="mt-2 opacity-60">
              {setAside.map((c) => (
                <CauseRow key={c.patternKey} cause={c} rows={rows} onOpenScreen={onOpenScreen} verdicts={verdicts ?? null} focused={c.patternKey === focusFinding} />
              ))}
            </ListRows>
          </details>
        ) : null}
      </section>
    </Card>
  )
}

/** "Seen on Settings": a link-weight button on the row's second line, 32 px tall without growing it. */
const SEEN_ON =
  '-my-1.5 inline-flex min-h-8 max-w-56 items-center rounded-md align-middle text-xs font-medium text-link hover:bg-surface-overlay hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:my-0 max-sm:min-h-10'

/**
 * One problem, one line (2026-12-10, the lead on the owner's delegation): its mark, the problem, its
 * fix cut to one line, where it was seen, and its verdict buttons at the row's right edge. What is
 * wrong, where, the whole fix and the screens it was seen on open with the row.
 */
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
  const screens = causeScreenList(c, rows)
  const serious = causeIsSerious(c) && !fixed
  const disagree = c.kind === 'contradiction'
  const { short, detail } = splitCauseTitle(c.title)
  // On a phone three buttons took a line of every row: there the row opens, and its verdict is inside.
  const phone = useMediaQuery(PHONE)
  const verdict = (compact: boolean) =>
    verdicts ? <ScreensFindingActions projectId={verdicts.projectId} runId={verdicts.runId} cause={c} onChanged={verdicts.onChanged} checkedAt={verdicts.checkedAt ?? null} compact={compact} /> : null
  const id = `cause-${c.patternKey.replace(/[^a-z0-9_-]/gi, '-')}`
  useEffect(() => {
    if (focused) document.getElementById(id)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focused, id])
  return (
    <ListRow
      id={id}
      data-testid="screens-cause"
      data={{ finding: c.patternKey }}
      className={`${TITLE_FIRST} ${focused ? 'rounded-md ring-2 ring-brand/40' : ''}`}
      // A linked finding (?finding=) opens.
      defaultOpen={focused}
      toggleLabel={`More on: ${short}`}
      mark={
        <>
          <StatusGlyph tone={causeTone(c, fixed)} />
          <span className="sr-only">{fixed ? 'Fixed since this check: ' : serious ? 'Serious: ' : 'Worth fixing: '}</span>
        </>
      }
      title={
        <span className="inline-flex min-w-0 max-w-full items-center gap-2 font-semibold">
          <span className={`min-w-0 ${ROW_SUB_CUT}`} title={short}>
            {short}
          </span>
          {disagree ? <Badge className="shrink-0 max-sm:hidden">Screens disagree</Badge> : null}
        </span>
      }
      sub={
        // Where it was seen sits on this line, not in the shared facts column: with that column and
        // one long verdict, every title in the list had no width left (live, 2026-12-22).
        <span title={c.fix}>
          {c.mark && causeDismissed(c) ? <span className="text-fg-muted">{markLine(c.mark)} · </span> : null}
          {screens.length === 1 && phone ? (
            <span>{disagree ? 'On' : 'Seen on'} {screens[0]!.label}</span>
          ) : screens.length === 1 ? (
            <button type="button" className={SEEN_ON} title={screens[0]!.label} onClick={() => onOpenScreen(screens[0]!.key)}>
              <span className="truncate">
                {disagree ? 'On' : 'Seen on'} {screens[0]!.label}
              </span>
            </button>
          ) : screens.length > 1 ? (
            <span className="whitespace-nowrap">{disagree ? `Compares ${screens.length} screens` : `Seen on ${screens.length} screens`}</span>
          ) : null}
          {screens.length > 0 ? ' · ' : null}
          <span className="font-medium text-fg">Fix: </span>
          {c.fix}
        </span>
      }
      actions={phone ? null : verdict(true)}
      detail={
        <div className="flex max-w-reading flex-col gap-1.5 text-sm text-fg-secondary" id={`${id}-more`}>
          {phone ? verdict(false) : null}
          {c.problem ? (
            <p>
              <span className="font-medium text-fg">What is wrong: </span>
              {c.problem}
            </p>
          ) : null}
          {detail ? <p className="text-xs text-fg-muted">Where: {detail}</p> : null}
          {screens.length > 1 && disagree ? (
            <p className="text-xs text-fg-muted">These screens say different things about the same subject. The problem may show on only one of them.</p>
          ) : null}
          {screens.length > (phone ? 0 : 1) ? (
            <ul className="flex flex-wrap gap-1.5 pt-1" aria-label={`${disagree ? 'Screens compared' : 'Screens with'}: ${short}`} data-testid="screens-cause-screens">
              {screens.map((s) => (
                <li key={s.key}>
                  <button type="button" className="inline-flex min-h-8 items-center rounded-md border border-edge-subtle bg-surface-raised px-2.5 text-xs font-medium text-fg hover:border-edge hover:bg-surface-hover max-sm:min-h-10" onClick={() => onOpenScreen(s.key)} title={s.key}>
                    {s.label}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      }
    />
  )
}

/** Between a phone and 1024 px the title has its own line and the buttons stand under it: beside them ten letters were left of it. */
const TITLE_FIRST =
  'sm:max-lg:[&>[data-list-row-line]]:flex-wrap sm:max-lg:[&>[data-list-row-line]]:gap-y-1 sm:max-lg:[&>[data-list-row-line]>:first-child]:basis-full sm:max-lg:[&>[data-list-row-line]>:last-child]:ml-auto'

type ScreensCausesRows = ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>>

/** Where a verdict is saved, and when the check shown started (a fix after it is "fixed since this check"). */
export type Verdicts = { projectId: string; runId: string; onChanged: () => void; checkedAt?: string | null }
