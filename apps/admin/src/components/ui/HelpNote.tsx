/**
 * FILE: apps/admin/src/components/ui/HelpNote.tsx
 * PURPOSE: An explanation behind an (i), read on request (owner, 2026-12-15: "text walls? I thought
 *          we discussed about this already?"; ADR 0099 amendment). A paragraph that explains a page
 *          or a section moves here: the (i) takes one line height, the words open under it, links in
 *          them still work, and screen readers and tests read the same text as before.
 *
 *          For one sentence on a number, use InfoHint (a tooltip). For a step the person must take,
 *          keep one visible line instead: that is an instruction, not an explanation.
 */

import type { ReactNode } from 'react'
import { IconInfo } from '../icons'

export function HelpNote({
  children,
  label = 'About this',
  className = '',
  id,
  'data-testid': testId,
}: {
  children: ReactNode
  /** What the (i) opens, for screen readers and the hover title. */
  label?: string
  className?: string
  id?: string
  'data-testid'?: string
}) {
  return (
    <details className={`group text-2xs text-fg-secondary ${className}`} id={id} data-testid={testId} data-help-note="">
      <summary
        className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 [&::-webkit-details-marker]:hidden"
        aria-label={label}
        title={label}
      >
        <IconInfo size={13} aria-hidden className="shrink-0" />
      </summary>
      <div className="mt-1 max-w-prose leading-relaxed">{children}</div>
    </details>
  )
}
