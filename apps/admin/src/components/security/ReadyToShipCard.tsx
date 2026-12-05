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
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Callout } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import { LINK_ACCENT } from '../../lib/chipTone'
import { shipRowWord, type ShipRow, type ShipRowId, type ShipVerdict } from '../../lib/readyToShip'
import { CommandText } from './CommandText'

const CALLOUT_TONE: Record<ShipVerdict['tone'], 'info' | 'warn' | 'danger' | 'neutral'> = { ok: 'neutral', danger: 'danger', warn: 'warn', info: 'info' }

/** The link's words say where it goes ("Go there" said nothing). */
function linkText(r: ShipRow): string {
  if (r.href === '/connect') return r.id === 'supabase' ? 'Connect Supabase' : 'Connect GitHub'
  switch (r.id) {
    case 'probes':
      return 'Open probes'
    case 'proof':
      return 'Set it up'
    case 'quality':
      return 'Open Fixes'
    default:
      return 'Open'
  }
}

function RowLink({ r }: { r: ShipRow }) {
  if (r.state === 'ok' || r.running) return null
  // The page's own sections (findings, AI and agents) sit right below: no link to the same page.
  if (r.href === '/security') return null
  const cls = `shrink-0 text-xs ${LINK_ACCENT}`
  if (r.href.includes('#')) return <a href={r.href.slice(r.href.indexOf('#'))} className={cls}>{linkText(r)}</a>
  return <Link to={r.href} className={cls}>{linkText(r)}</Link>
}

/** `details` replaces a row's sentence (the page passes its own, more exact, check status lines). */
export function ReadyToShipCard({ verdict, details = {} }: { verdict: ShipVerdict; details?: Partial<Record<ShipRowId, ReactNode>> }) {
  const sentence = (r: ShipRow) => (
    <>
      {details[r.id] ?? <CommandText text={r.detail} />}
      {details[r.id] && r.note ? <> <CommandText text={r.note} /></> : null}
    </>
  )
  return (
    <Callout tone={CALLOUT_TONE[verdict.tone]} label="Ready to ship?">
      <div data-status-region="ready-to-ship" className="min-w-0">
        <span className="block font-medium wrap-break-word" data-testid="ready-to-ship">{verdict.headline}</span>
        <ul className="mt-2 divide-y divide-rule-subtle" data-testid="ready-to-ship-rows">
          {verdict.rows.map((r) => (
            // Columns from sm: the check, its word, its reason, its link. On a phone: the check and its
            // word on one line, the reason under them, wrapping instead of scrolling sideways.
            <li key={r.id} data-testid={`ready-row-${r.id}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5 text-sm">
              <span className="font-medium sm:w-48 sm:shrink-0">{r.label}</span>
              <StatusWord state={shipRowWord(r)} className="ml-auto sm:ml-0 sm:w-28 sm:shrink-0" />
              <span className="min-w-0 basis-full text-fg-secondary wrap-break-word sm:flex-1 sm:basis-0">{sentence(r)}</span>
              <RowLink r={r} />
            </li>
          ))}
        </ul>
      </div>
    </Callout>
  )
}
