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
import { InsideCardContext } from '../../lib/insideCard'
import { StatusGlyph } from '../signal/StatusGlyph'
import { StatusWord } from './StatusWord'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { StatusWordState } from '../../lib/statusWords'

interface StatusSummaryRow {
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

const GLYPH = { info: 'info', warn: 'warn', danger: 'danger', neutral: 'ok' } as const

function RowLink({ to, children }: { to: string; children: ReactNode }) {
  const cls = `shrink-0 text-xs ${LINK_ACCENT}`
  if (to.startsWith('#')) return <a href={to} className={cls}>{children}</a>
  return <Link to={to} className={cls}>{children}</Link>
}

export function StatusSummary({ label, tone, headline, rows, 'data-testid': testId = 'status-summary' }: StatusSummaryProps) {
  return (
    // A panel, never a tinted block: each row says its own state, and a whole table on amber said
    // "needs you" for the rows that are fine too (ADR 0147).
    <section aria-label={label} className="layout-section" data-tone={tone}>
      <InsideCardContext.Provider value>
      <div data-status-region={testId} className="@container min-w-0">
        <h2 className="text-sm font-semibold text-fg">{label}</h2>
        <p className="mt-1 flex items-start gap-1.5 text-sm text-fg">
          <StatusGlyph tone={GLYPH[tone]} className="mt-1" />
          <span className="min-w-0 wrap-break-word" data-testid={`${testId}-headline`}>{headline}</span>
        </p>
        <ul className="mt-2 divide-y divide-rule-subtle" data-testid={`${testId}-rows`}>
          {rows.map((r) => (
            // Columns where they fit: the part, its word, its reason, its link. In a pane or on a phone the reason wraps under them.
            <li key={r.id} data-testid={`${testId}-row-${r.id}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5 text-sm">
              <span className="font-medium @2xl:w-48 @2xl:shrink-0">{r.label}</span>
              <StatusWord state={r.state} className="ml-auto @2xl:ml-0 @2xl:w-28 @2xl:shrink-0" />
              <span className="min-w-0 basis-full text-fg-secondary wrap-break-word @2xl:flex-1 @2xl:basis-0">{r.line}</span>
              <RowLink to={r.to}>{r.linkText} →</RowLink>
            </li>
          ))}
        </ul>
      </div>
      </InsideCardContext.Provider>
    </section>
  )
}
