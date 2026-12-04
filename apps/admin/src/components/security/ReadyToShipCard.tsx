/**
 * ReadyToShipCard — the Security page's one status (ADR 0107): "Ready to
 * ship?" over every check the app has, one row each, with where to go for a
 * row that blocks or did not run. The verdict comes from lib/readyToShip.ts.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Callout } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { ShipRowId, ShipRowState, ShipVerdict } from '../../lib/readyToShip'

const ROW_BADGE: Record<ShipRowState, { label: string; tone: 'ok' | 'danger' | 'warn' | 'neutral' }> = {
  ok: { label: 'OK', tone: 'ok' },
  to_fix: { label: 'To fix', tone: 'warn' },
  blocks: { label: 'Blocks', tone: 'danger' },
  needs_you: { label: 'Needs you', tone: 'warn' },
  partial: { label: 'Partly checked', tone: 'neutral' },
  not_checked: { label: 'Not checked', tone: 'neutral' },
}

const CALLOUT_TONE: Record<ShipVerdict['tone'], 'info' | 'warn' | 'danger' | 'neutral'> = { ok: 'neutral', danger: 'danger', warn: 'warn', info: 'info' }

/** `details` replaces a row's sentence (the page passes its own check status lines). */
export function ReadyToShipCard({ verdict, details = {} }: { verdict: ShipVerdict; details?: Partial<Record<ShipRowId, ReactNode>> }) {
  return (
    <Callout tone={CALLOUT_TONE[verdict.tone]} label="Ready to ship?">
      <span className="block font-medium" data-testid="ready-to-ship">{verdict.headline}</span>
      <ul className="mt-2 flex flex-col gap-1" data-testid="ready-to-ship-rows">
        {verdict.rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline gap-2 text-sm" data-testid={`ready-row-${r.id}`}>
            <Badge tone={ROW_BADGE[r.state].tone}>{ROW_BADGE[r.state].label}</Badge>
            <span className="font-medium">{r.label}:</span>
            <span className="text-fg-secondary">
              {details[r.id] ?? r.detail}
              {details[r.id] && r.note ? <> {r.note}</> : null}
            </span>
            {r.state !== 'ok' && (
              r.href.includes('#') ? (
                <a href={r.href.slice(r.href.indexOf('#'))} className={`text-xs ${LINK_ACCENT}`}>Go there</a>
              ) : r.href === '/security' ? null : (
                <Link to={r.href} className={`text-xs ${LINK_ACCENT}`}>Go there</Link>
              )
            )}
          </li>
        ))}
      </ul>
    </Callout>
  )
}
