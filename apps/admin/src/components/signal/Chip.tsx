/**
 * FILE: apps/admin/src/components/signal/Chip.tsx
 * PURPOSE: The kit's slim label chip (2026-11-18, moved from components/providers/providerMarks):
 *          a provider, an app, a parameter. Neutral by default; `strong` for the thing a row is
 *          about, `danger` for a problem word ("tried last"). A state is never a Chip: use
 *          StatusPill, which carries the state's glyph and colour.
 */

import type { ReactNode } from 'react'

export type ChipTone = 'neutral' | 'strong' | 'danger'

// An outlined tag on the panel colour, never a tint (ADR 0076). Danger is its ink and edge, not a wash.
const TONE: Record<ChipTone, string> = {
  neutral: 'border-edge-subtle text-fg-secondary',
  strong: 'border-edge text-fg',
  danger: 'border-danger-edge text-danger-foreground',
}

export function Chip({ children, title, tone = 'neutral', className = '' }: { children: ReactNode; title?: string; tone?: ChipTone; className?: string }) {
  return (
    // mushi-mushi-allowlist: the label primitive itself; TONE is an outlined edge + ink, never a tint
    <span title={title} className={`inline-flex max-w-full items-center truncate rounded-xs border bg-surface-raised px-1.5 text-3xs leading-4 font-medium ${TONE[tone]} ${className}`}>
      {children}
    </span>
  )
}
