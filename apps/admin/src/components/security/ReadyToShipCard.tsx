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
 */

import type { ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { StatusSummary } from '../ui/StatusSummary'
import { shipRowWord, type ShipRow, type ShipRowId, type ShipVerdict } from '../../lib/readyToShip'
import { shipRowTarget } from '../../lib/securityViews'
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

/** `details` replaces a row's sentence (the page passes its own, more exact, check status lines). */
export function ReadyToShipCard({ verdict, details = {} }: { verdict: ShipVerdict; details?: Partial<Record<ShipRowId, ReactNode>> }) {
  const { search } = useLocation()
  // Why a row is not checked comes first, before what the part that ran found (r8 walk #12:
  // "Not checked · Nothing to fix in the checks that ran; 4 worth a look").
  // Text walls round 3: when several rows are stale, "Scan again before you ship." is said once,
  // in the headline; each row keeps its own "Last scanned N days ago." reason (T6).
  const staleShared = verdict.rows.filter((r) => r.note?.endsWith(STALE_TAIL)).length > 1
  const once = (text: string) => (staleShared && text.endsWith(STALE_TAIL) ? text.slice(0, -STALE_TAIL.length) : text)
  const sentence = (r: ShipRow) => (
    <>
      {details[r.id] && r.note ? <><CommandText text={once(r.note)} />{' '}</> : null}
      {details[r.id] ?? <CommandText text={once(r.detail)} />}
    </>
  )
  return (
    <StatusSummary
      label="Ready to ship?"
      tone={CALLOUT_TONE[verdict.tone]}
      headline={staleShared ? <>{verdict.headline} {STALE_TAIL.trim()}</> : verdict.headline}
      data-testid="ready-to-ship"
      rows={verdict.rows.map((r) => ({ id: r.id, label: r.label, state: shipRowWord(r), line: sentence(r), ...rowTarget(r, search) }))}
    />
  )
}
