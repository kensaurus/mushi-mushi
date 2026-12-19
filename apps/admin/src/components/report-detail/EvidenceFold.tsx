/**
 * FILE: apps/admin/src/components/report-detail/EvidenceFold.tsx
 * PURPOSE: One row of the bug page's Evidence area (console review 2026-12-18, P1; ADR 0147 §3).
 *          Closed, it is one line: the source's name and what it holds ("Console · 3 errors").
 *
 * - It opens by default only when the page says the row is needed to decide.
 * - A row that shows an error, or a state that needs you, never starts folded, and opens if one
 *   arrives later.
 * - The anchor (`#report-console-logs`) stays on the page while the row is closed, and a link
 *   to it opens the row, so the strip's evidence links still land on what they name.
 *
 * Inside the Evidence section the shared DisclosurePanel draws only a hairline (ADR 0147 §1).
 */

import { useEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { Badge, DisclosurePanel } from '../ui'

export function EvidenceFold({
  id,
  title,
  icon,
  note,
  failing = false,
  needsYou = false,
  defaultOpen = false,
  testId,
  children,
}: {
  /** The anchor other parts of the page link to. */
  id?: string
  title: string
  icon?: ReactNode
  /** What the row holds, in words: "3 errors", "12 requests". */
  note?: string | null
  /** The row shows an error: it starts open and its note is a danger dot and word (ADR 0077). */
  failing?: boolean
  /** The row holds something that needs you (a threshold crossed, an issue left open): it starts open, a warn dot. */
  needsYou?: boolean
  /** Has content and is needed to decide. */
  defaultOpen?: boolean
  testId?: string
  children: ReactNode
}) {
  const { hash } = useLocation()
  const attention = failing || needsYou
  const [open, setOpen] = useState(defaultOpen || attention)
  useEffect(() => {
    if (attention) setOpen(true)
  }, [attention])
  useEffect(() => {
    if (id && hash === `#${id}`) setOpen(true)
  }, [hash, id])

  return (
    <div id={id} className="scroll-mt-20" data-testid={testId} data-open={open ? 'true' : 'false'} data-attention={failing ? 'failing' : needsYou ? 'needs-you' : undefined}>
      <DisclosurePanel
        open={open}
        onOpenChange={setOpen}
        title={
          <span className="inline-flex items-center gap-1.5">
            {icon}
            {title}
          </span>
        }
        trailing={
          note ? (
            attention ? (
              <Badge tone={failing ? 'danger' : 'warn'}>{note}</Badge>
            ) : (
              <span className="text-xs font-normal text-fg-secondary">· {note}</span>
            )
          ) : null
        }
      >
        {children}
      </DisclosurePanel>
    </div>
  )
}
