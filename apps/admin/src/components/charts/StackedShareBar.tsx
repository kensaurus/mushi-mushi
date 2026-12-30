/**
 * FILE: apps/admin/src/components/charts/StackedShareBar.tsx
 * PURPOSE: A dense one-line stacked bar for a few counts that add up to a
 *          whole ("Who opens fixes: server 0 · local 5 · nobody 5"), with a
 *          legend that keeps the numbers. Each legend mark has its own shape
 *          so the split reads without colour. Owner's walkthrough, 2026-11-17:
 *          "show it as a picture".
 */

import { Link } from 'react-router-dom'
import { Sign } from '../signal/Sign'

export interface ShareSegment {
  key: string
  label: string
  value: number
  /** A bg-* token class for the bar. */
  barClass: string
  /** The matching text-* class for the legend glyph. */
  textClass: string
  /** A glyph for the legend (● ■ ▲ …), so the split never depends on colour. */
  glyph: string
  /** Nobody has checked these: stripes, as beside a bug (ADR 0169). */
  unsure?: boolean
  /** The list this part counts: its key becomes a link. */
  to?: string
}

export function StackedShareBar({ segments, of, ariaLabel, className = '' }: { segments: readonly ShareSegment[]; /** The whole the parts are taken from, when they do not fill it: the rest stays an empty track. */ of?: number; ariaLabel: string; className?: string }) {
  const total = segments.reduce((n, s) => n + Math.max(0, s.value), 0)
  const whole = Math.max(total, of ?? 0)
  const summary = segments.map((s) => `${s.label} ${s.value}`).join(', ')
  return (
    <div className={`min-w-0 space-y-1 ${className}`}>
      <div
        role="img"
        aria-label={`${ariaLabel}: ${summary}`}
        className={`share-bar flex h-2 w-full min-w-0 gap-0.5 ${total > 0 && whole === total ? '' : 'rounded-xs bg-surface-overlay'}`}
        data-testid="stacked-share-bar"
      >
        {total > 0 &&
          segments
            .filter((s) => s.value > 0)
            .map((s) => (
              <span
                key={s.key}
                className={`h-full min-w-1 rounded-xs ${s.barClass}`}
                title={`${s.label} ${s.value.toLocaleString('en-US')}`}
                style={{ width: `${(s.value / whole) * 100}%` }}
                data-segment={s.key}
                data-unsure={s.unsure || undefined}
              />
            ))}
      </div>
      {/* Hidden from screen readers while it only repeats the bar's name; a key with links is read. */}
      <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-secondary" aria-hidden={segments.some((s) => s.to) ? undefined : true}>
        {segments.map((s) => (
          <li key={s.key} className="inline-flex items-center gap-1">
            <Sign char={s.glyph} className={s.textClass} />
            <span className="font-semibold tabular-nums text-fg">{s.value.toLocaleString('en-US')}</span>
            {s.to ? (
              <Link to={s.to} className="inline-flex min-h-6 items-center underline decoration-edge underline-offset-2 hover:decoration-fg max-sm:min-h-10">
                {s.label}
              </Link>
            ) : (
              <span>{s.label}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
