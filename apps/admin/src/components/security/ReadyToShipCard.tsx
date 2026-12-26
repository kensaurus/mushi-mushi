/**
 * ReadyToShipCard — the Security page's one status (ADR 0107): "Ready to
 * ship?" over every check the app has. The verdict comes from
 * lib/readyToShip.ts.
 *
 * Comprehension pass (2026-12-05, the owner: "many uiux is not making any
 * sense"). The live walk found the "Next:" line repeating its row word for
 * word, a CLI command in a status line, four status vocabularies on one card
 * ("Partly checked", "Not checked", "OK", "Go there") and the card scrolling
 * sideways at 390. Now:
 *  - one sentence answers the question, and counts what is open;
 *  - one ruled row per check: its name, one shared status word (OK / Needs
 *    you / Not checked / Running), one reason, and one link named for where
 *    it goes;
 *  - no "Next:" line: the first row that needs you is the next step;
 *  - every check is a row, so nothing hides behind "What each one needs".
 *
 * One job per view (r13): the card is the page's navigation. It renders StatusSummary, and every
 * row links to the view or page where that check lives (2 of 5 rows linked before; owner, 2026-12-07).
 * The card stands in the pane beside the findings; the other views carry one line of it (ShipLine).
 */

import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { StateMarks } from '../signal/StateMarks'
import { StatusGlyph } from '../signal/StatusGlyph'
import { StatusSummary } from '../ui/StatusSummary'
import { StatusWord } from '../ui/StatusWord'
import { shipRowWord, type ShipRow, type ShipRowId, type ShipVerdict } from '../../lib/readyToShip'
import { securityViewHref, shipRowTarget } from '../../lib/securityViews'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT } from '../../lib/statusWords'
import { CommandText } from './CommandText'

const CALLOUT_TONE: Record<ShipVerdict['tone'], 'info' | 'warn' | 'danger' | 'neutral'> = { ok: 'neutral', danger: 'danger', warn: 'warn', info: 'info' }

/**
 * Where a row goes (console IA r13: the summary is the navigation). Every row links, OK and
 * running ones too: the page's own checks to their view, the others to their page. A check not
 * connected yet goes to Connect, named for what it connects.
 */
function rowTarget(r: ShipRow, search: string): { to: string; linkText: string } {
  if (r.href === '/connect') return { to: '/connect', linkText: r.id === 'supabase' ? 'Connect Supabase' : 'Connect GitHub' }
  return shipRowTarget(r.id, r.href, search)
}

/** The instruction lib/readyToShip.ts ends a stale row's reason with. */
const STALE_TAIL = ' Scan again before you ship.'

interface Props {
  verdict: ShipVerdict
  /** Replaces a row's sentence (the page passes its own, more exact, check status lines). */
  details?: Partial<Record<ShipRowId, ReactNode>>
  /** Where the Supabase row leads, when the card stands beside the findings themselves. */
  findingsTo?: { to: string; linkText: string }
}

const isStaleShared = (verdict: ShipVerdict) => verdict.rows.filter((r) => r.note?.endsWith(STALE_TAIL)).length > 1

/** A row's reason. Why it is not checked comes first, before what the part that ran found (r8 walk #12:
 *  "Not checked · Nothing to fix in the checks that ran; 4 worth a look"). */
function RowSentence({ row, detail, staleShared }: { row: ShipRow; detail?: ReactNode; staleShared: boolean }) {
  // Text walls round 3: when several rows are stale, "Scan again before you ship." is said once,
  // in the headline; each row keeps its own "Last scanned N days ago." reason (T6).
  const once = (text: string) => (staleShared && text.endsWith(STALE_TAIL) ? text.slice(0, -STALE_TAIL.length) : text)
  return (
    <>
      {detail && row.note ? <><CommandText text={once(row.note)} />{' '}</> : null}
      {detail ?? <CommandText text={once(row.detail)} />}
    </>
  )
}

function shipHeadline(verdict: ShipVerdict): string {
  return isStaleShared(verdict) ? `${verdict.headline}${STALE_TAIL}` : verdict.headline
}

export function ReadyToShipCard({ verdict, details = {}, findingsTo }: Props) {
  const { search } = useLocation()
  const staleShared = isStaleShared(verdict)
  return (
    <StatusSummary
      label="Ready to ship?"
      tone={CALLOUT_TONE[verdict.tone]}
      headline={shipHeadline(verdict)}
      data-testid="ready-to-ship"
      rows={verdict.rows.map((r) => ({ id: r.id, label: r.label, state: shipRowWord(r), line: <RowSentence row={r} detail={details[r.id]} staleShared={staleShared} />, ...(r.id === 'supabase' && findingsTo && r.href !== '/connect' ? findingsTo : rowTarget(r, search)) }))}
    />
  )
}

const GLYPH = { ok: 'ok', danger: 'danger', warn: 'warn', info: 'info' } as const

/** The answer in a word, for the row that opens the whole of it. */
export const SHIP_WORD: Record<ShipVerdict['state'], string> = { blocked: 'Not ready', needs_you: 'Not ready yet', not_proven: 'Not proven', ready: 'Ready' }

/** Every check of the answer as one mark, in the order of the card's rows. A check that did not run is an empty ring. */
export function ShipMarks({ verdict }: { verdict: ShipVerdict }) {
  const marks = verdict.rows.map((r) => ({ id: r.id, label: r.label, status: STATUS_WORD_MARK[shipRowWord(r)], word: STATUS_WORD_TEXT[shipRowWord(r)] }))
  // The words stand beside the list, in the card.
  return <StateMarks marks={marks} label="Checks before you ship" counts={false} />
}

/** The answer drawn: the sign beside "Ready to ship?". */
function ShipGlyph({ verdict }: { verdict: ShipVerdict }) {
  return <StatusGlyph tone={GLYPH[verdict.tone]} />
}

/** On a view that has the page to itself: how its own check stands, and the way to the whole answer. */
export function ShipLine({ verdict, details = {}, row }: Omit<Props, 'findingsTo'> & { /** The check this view shows; null for one that is no part of the answer. */ row: ShipRowId | null }) {
  const { search } = useLocation()
  const own = row ? verdict.rows.find((r) => r.id === row) : undefined
  return (
    <section aria-label="Ready to ship?" className="layout-section flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm" data-testid="ship-line">
      {own ? (
        <>
          <StatusWord state={shipRowWord(own)} />
          <span className="min-w-0 flex-1 basis-64 text-fg wrap-break-word">
            <RowSentence row={own} detail={details[own.id]} staleShared={false} />
          </span>
        </>
      ) : null}
      <Link to={`${securityViewHref('findings', search)}&finding=ready`} className="tap inline-flex min-h-8 items-center gap-1.5 text-fg-secondary hover:text-fg max-sm:min-h-11">
        <ShipGlyph verdict={verdict} /> {verdict.headline} <span aria-hidden="true">›</span>
      </Link>
    </section>
  )
}
