/**
 * FILE: apps/admin/src/components/bug/AgeBar.tsx
 * PURPOSE: How long a bug has waited, as four steps that fill and darken: today, this week, this month, longer.
 *          The age in words stands beside it, so the bar is hidden from screen readers.
 */

import { ageStep } from '../../lib/bugLook'

export function AgeBar({ at, className = '' }: { at: string | null | undefined; className?: string }) {
  const step = ageStep(at)
  if (!step) return null
  return (
    <span aria-hidden="true" data-age-step={step} className={`age-bar ${className}`}>
      {[1, 2, 3, 4].map((i) => <span key={i} data-on={i <= step || undefined} />)}
    </span>
  )
}
