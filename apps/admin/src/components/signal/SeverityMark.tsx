/**
 * FILE: apps/admin/src/components/signal/SeverityMark.tsx
 * PURPOSE: A severity as a shape in its colour: a triangle for critical, then a diamond, a disc, a ring, and a
 *          dash for one nobody scored. `flat` is the shape alone in the text's colour, for a cell that already
 *          has the severity's fill. Decorative: the word beside it names the severity.
 */

import type { ReactNode } from 'react'
import { severityLook, type SeverityLookKey } from '../../lib/severityTraffic'

const SHAPE: Record<SeverityLookKey, ReactNode> = {
  critical: <path d="M7 1.4 13 12.6H1z" />,
  high: <path d="M7 1 13 7l-6 6-6-6z" />,
  medium: <circle cx="7" cy="7" r="5.5" />,
  low: <circle cx="7" cy="7" r="4.3" strokeWidth="2.4" />,
  unrated: <path d="M2 7h10" strokeWidth="2.6" />,
}

export function SeverityMark({ severity, flat = false, className = 'size-3' }: { severity: string | null | undefined; flat?: boolean; className?: string }) {
  const { key, fill } = severityLook(severity)
  // Low is a ring in every theme: filled, it would be the disc of medium.
  const look = `${key === 'low' ? 'fill-none' : flat ? 'fill-current' : fill} ${flat ? 'stroke-current' : 'stroke-sev-line'}`
  return (
    <svg viewBox="0 0 14 14" aria-hidden="true" data-severity-mark={key} strokeWidth="1.3" strokeLinejoin="round" className={`inline-block shrink-0 overflow-visible ${look} ${className}`}>
      {SHAPE[key]}
    </svg>
  )
}
