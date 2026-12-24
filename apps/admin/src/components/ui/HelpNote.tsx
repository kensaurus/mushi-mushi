/**
 * FILE: apps/admin/src/components/ui/HelpNote.tsx
 * PURPOSE: An explanation behind an (i), read on request (owner, 2026-12-15: "text walls? I thought
 *          we discussed about this already?"; ADR 0099 amendment). A paragraph that explains a page
 *          or a section moves here: the (i) takes one line height, the words open under it, links in
 *          them still work, and screen readers and tests read the same text as before.
 *
 *          For one sentence on a number, use InfoHint (a tooltip). For a step the person must take,
 *          keep one visible line instead: that is an instruction, not an explanation. `lead` is that
 *          line: it stays on screen with the (i) beside it, and the rest opens under both (text walls
 *          round 5: helpers had built "one visible line + (i)" by hand about 15 times). Without a lead
 *          the sign says its `label` in words: on a line of its own a bare (i) explained nothing
 *          (2026-12-24).
 */

import { useId, useState, type ReactNode } from 'react'
import { IconInfo } from '../icons'

const TRIGGER =
  'tap inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 [&::-webkit-details-marker]:hidden'

export function HelpNote({
  children,
  lead,
  label = 'About this',
  className = '',
  id,
  role,
  'data-testid': testId,
}: {
  children: ReactNode
  /**
   * One visible line (an instruction, a warning, a state) that stays on screen beside the (i). The
   * wrapper then takes `className` for its text size and colour; the explanation opens under it.
   */
  lead?: ReactNode
  /** What the (i) opens. Said beside it, unless a `lead` stands there; then for screen readers and the hover title. */
  label?: string
  className?: string
  id?: string
  /** For a lead line that is a live state ("status"). */
  role?: string
  'data-testid'?: string
}) {
  const bodyId = useId()
  const [open, setOpen] = useState(false)
  if (lead != null) {
    // A button, not a <details>: the line sits beside the (i) and the words open under both, which a
    // <summary> cannot do without taking the line into its own accessible name.
    return (
      <div className={className} id={id} role={role} data-testid={testId} data-help-note="" data-help-note-lead="">
        <div className="flex items-start gap-1">
          <span className="min-w-0">{lead}</span>
          <button
            type="button"
            data-hint
            className={`${TRIGGER} mt-0.5 shrink-0`}
            aria-label={label}
            title={label}
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen((o) => !o)}
          >
            <IconInfo size={13} aria-hidden className="shrink-0" />
          </button>
        </div>
        <div id={bodyId} hidden={!open} className="mt-1 max-w-prose text-2xs leading-relaxed text-fg-secondary">
          {children}
        </div>
      </div>
    )
  }
  return (
    // On a phone the 40 px switch above a note reaches into it: 4 px keeps the two apart.
    <details className={`group text-2xs text-fg-secondary max-sm:mt-1 ${className}`} id={id} data-testid={testId} data-help-note="">
      <summary data-hint className={TRIGGER} >
        <IconInfo size={13} aria-hidden className="shrink-0" />
        <span className="text-xs underline decoration-dotted underline-offset-2">{label}</span>
      </summary>
      <div className="mt-1 max-w-prose leading-relaxed">{children}</div>
    </details>
  )
}
