/**
 * ReadyToShipCard — the Security page's one status (ADR 0107): "Ready to
 * ship?" over every check the app has. It leads with the one next step (the
 * most urgent row that is not OK), lists the checks that ran one per row, and
 * groups the checks that did not run into one line, so five "Not checked"
 * rows never read as a wall. The verdict comes from lib/readyToShip.ts.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Callout } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { ShipRow, ShipRowId, ShipRowState, ShipVerdict } from '../../lib/readyToShip'
import { CommandText } from './CommandText'

const ROW_BADGE: Record<ShipRowState, { label: string; tone: 'ok' | 'danger' | 'warn' | 'neutral' }> = {
  ok: { label: 'OK', tone: 'ok' },
  to_fix: { label: 'To fix', tone: 'warn' },
  blocks: { label: 'Blocks', tone: 'danger' },
  needs_you: { label: 'Needs you', tone: 'warn' },
  partial: { label: 'Partly checked', tone: 'neutral' },
  not_checked: { label: 'Not checked', tone: 'neutral' },
}

const CALLOUT_TONE: Record<ShipVerdict['tone'], 'info' | 'warn' | 'danger' | 'neutral'> = { ok: 'neutral', danger: 'danger', warn: 'warn', info: 'info' }

function GoThere({ r }: { r: ShipRow }) {
  if (r.state === 'ok') return null
  if (r.href.includes('#')) return <a href={r.href.slice(r.href.indexOf('#'))} className={`text-xs ${LINK_ACCENT}`}>Go there</a>
  if (r.href === '/security') return null
  return <Link to={r.href} className={`text-xs ${LINK_ACCENT}`}>Go there</Link>
}

/** `details` replaces a row's sentence (the page passes its own check status lines). */
export function ReadyToShipCard({ verdict, details = {} }: { verdict: ShipVerdict; details?: Partial<Record<ShipRowId, ReactNode>> }) {
  const sentence = (r: ShipRow) => (
    <>
      {details[r.id] ?? <CommandText text={r.detail} />}
      {details[r.id] && r.note ? <> <CommandText text={r.note} /></> : null}
    </>
  )
  // A check running now is its own row ("Running"), never grouped as "did not run".
  const notChecked = verdict.rows.filter((r) => r.state === 'not_checked' && !r.running)
  // One check that did not run stays a row; two or more become one line.
  const grouped = notChecked.length > 1
  const shown = grouped ? verdict.rows.filter((r) => r.state !== 'not_checked' || r.running) : verdict.rows
  const next = verdict.next
  return (
    <Callout tone={CALLOUT_TONE[verdict.tone]} label="Ready to ship?">
      <span className="block font-medium" data-testid="ready-to-ship">{verdict.headline}</span>
      {next && (
        <p className="mt-1 text-sm" data-testid="ready-next">
          <span className="font-medium">Next:</span> {next.label}: <span className="text-fg-secondary">{sentence(next)}</span> <GoThere r={next} />
        </p>
      )}
      <ul className="mt-2 flex flex-col gap-1" data-testid="ready-to-ship-rows">
        {shown.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline gap-2 text-sm" data-testid={`ready-row-${r.id}`}>
            <Badge tone={r.running ? 'neutral' : ROW_BADGE[r.state].tone}>{r.running ? 'Running' : ROW_BADGE[r.state].label}</Badge>
            <span className="font-medium">{r.label}:</span>
            <span className="text-fg-secondary">{sentence(r)}</span>
            <GoThere r={r} />
          </li>
        ))}
        {grouped && (
          <li className="text-sm" data-testid="ready-not-checked">
            <div className="flex flex-wrap items-baseline gap-2">
              <Badge tone="neutral">Not checked</Badge>
              <span className="text-fg-secondary">
                {notChecked.length} checks did not run: {notChecked.map((r) => r.label).join(', ')}.
              </span>
            </div>
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-fg-secondary">What each one needs</summary>
              <ul className="mt-1 flex flex-col gap-1">
                {notChecked.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-baseline gap-2" data-testid={`ready-row-${r.id}`}>
                    <span className="font-medium">{r.label}:</span>
                    <span className="text-fg-secondary">{sentence(r)}</span>
                    <GoThere r={r} />
                  </li>
                ))}
              </ul>
            </details>
          </li>
        )}
      </ul>
    </Callout>
  )
}
