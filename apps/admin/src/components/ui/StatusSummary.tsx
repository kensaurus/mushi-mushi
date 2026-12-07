/**
 * FILE: apps/admin/src/components/ui/StatusSummary.tsx
 * PURPOSE: The summary is the navigation (console IA rule 2, r13). One sentence answers the
 *          page's question; one row per part, each with its status word, one reason and a link to
 *          where that part lives (its tab, its section or its page). `to` is required: on Security
 *          only 2 of 5 rows linked anywhere, so the summary could not take you to its parts
 *          (owner, 2026-12-07).
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Callout } from './fields'
import { StatusWord } from './StatusWord'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { StatusWordState } from '../../lib/statusWords'

export interface StatusSummaryRow {
  id: string
  label: string
  state: StatusWordState
  /** One reason, in words. */
  line: ReactNode
  /** Where this part lives: `?tab=…` on the same page, `#anchor`, or a route. Required. */
  to: string
  /** Named for where it goes: "Findings", "Set it up", "Open Fixes". */
  linkText: string
}

export interface StatusSummaryProps {
  /** The page's question, as the card's label: "Ready to ship?". */
  label: string
  tone: 'info' | 'warn' | 'danger' | 'neutral'
  /** The one-sentence answer. */
  headline: ReactNode
  rows: readonly StatusSummaryRow[]
  'data-testid'?: string
}

function RowLink({ to, children }: { to: string; children: ReactNode }) {
  const cls = `shrink-0 text-xs ${LINK_ACCENT}`
  if (to.startsWith('#')) return <a href={to} className={cls}>{children}</a>
  return <Link to={to} className={cls}>{children}</Link>
}

export function StatusSummary({ label, tone, headline, rows, 'data-testid': testId = 'status-summary' }: StatusSummaryProps) {
  return (
    <Callout tone={tone} label={label}>
      <div data-status-region={testId} className="min-w-0">
        <span className="block font-medium wrap-break-word" data-testid={`${testId}-headline`}>{headline}</span>
        <ul className="mt-2 divide-y divide-rule-subtle" data-testid={`${testId}-rows`}>
          {rows.map((r) => (
            // Columns from sm: the part, its word, its reason, its link. On a phone the reason wraps under them.
            <li key={r.id} data-testid={`${testId}-row-${r.id}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5 text-sm">
              <span className="font-medium sm:w-48 sm:shrink-0">{r.label}</span>
              <StatusWord state={r.state} className="ml-auto sm:ml-0 sm:w-28 sm:shrink-0" />
              <span className="min-w-0 basis-full text-fg-secondary wrap-break-word sm:flex-1 sm:basis-0">{r.line}</span>
              <RowLink to={r.to}>{r.linkText} →</RowLink>
            </li>
          ))}
        </ul>
      </div>
    </Callout>
  )
}
