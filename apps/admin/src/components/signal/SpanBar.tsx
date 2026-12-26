/**
 * FILE: apps/admin/src/components/signal/SpanBar.tsx
 * PURPOSE: From the first to the last day something was seen, on a line all rows share (lib/spanScale.ts).
 *          The two ends are dots, because those two days are known; the stroke between them is light, because
 *          what happened in between is not. `weight` (0 to 1) makes the dots larger for more reports.
 */

import { spanPlace, type Span, type SpanScale } from '../../lib/spanScale'

export function SpanBar({ span, scale, weight = 0, label, className = '' }: { span: Span; scale: SpanScale; weight?: number; /** "Seen from 3 October to 20 December, 14 reports". */ label: string; className?: string }) {
  const place = spanPlace(span, scale)
  if (!place) return null
  const size = 8 + Math.round(Math.min(1, Math.max(0, weight)) * 8)
  const dot = (left: number, which: string) => (
    <span className="absolute top-1/2 -translate-1/2 rounded-full bg-fg ring-2 ring-surface-raised" style={{ left: `${left}%`, width: size, height: size }} data-end={which} />
  )
  return (
    <span role="img" aria-label={label} title={label} className={`block h-5 min-w-0 px-2 ${className}`} data-testid="span-bar">
      <span className="relative block h-full">
        <span className="absolute inset-x-0 top-1/2 border-t border-edge-subtle" />
        <span className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-fg-faint" style={{ left: `${place.left}%`, width: `${place.width}%` }} data-testid="span-bar-stroke" />
        {place.width > 0 ? dot(place.left, 'first') : null}
        {dot(place.left + place.width, 'last')}
      </span>
    </span>
  )
}
