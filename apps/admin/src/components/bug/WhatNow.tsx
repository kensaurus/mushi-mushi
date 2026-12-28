/**
 * FILE: apps/admin/src/components/bug/WhatNow.tsx
 * PURPOSE: The foot of an open bug: one sentence on what to do next and its buttons, in view while the bug is
 *          read. One button is filled (ADR 0163).
 */

import type { ReactNode } from 'react'
import { usePhone } from '../../lib/phone'

export function WhatNow({ line, note = null, children }: { line: string | null; /** Why something is not offered. */ note?: string | null; children: ReactNode }) {
  const phone = usePhone()
  return (
    <section className="what-now" aria-label="What now" data-testid="what-now" data-launcher-clear={phone ? 'foot' : undefined}>
      <h4 className="ground-word">What now</h4>
      {line ? <p className="line-clamp-3 text-sm text-fg text-pretty" title={line} data-testid="what-now-line">{line}</p> : null}
      {note ? <p className="line-clamp-2 text-sm text-fg-secondary text-pretty" title={note} data-testid="what-now-note">{note}</p> : null}
      {children}
    </section>
  )
}
