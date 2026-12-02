/**
 * FILE: apps/admin/src/components/ui/stat-line.tsx
 * PURPOSE: A page's numbers as one line of text (ADR 0081, owner 2026-12-02:
 *          "so much wastes space … not minimally dense"):
 *
 *            Last 14 days, not fixed:  ● Critical 0 · ● High 0 · ● Medium 1 · ● Low 0
 *
 *          Four or five tiles 100 px tall said the same thing. Each number is
 *          a label and a value at body size, with an optional dot for its
 *          tone. A number that filters the page is a toggle (`onClick`,
 *          `active`); one that opens a list is a link (`to`). What a tile's
 *          sub-line said goes in `detail`: the hover text, and read after
 *          the value by assistive tech, so nothing is lost to a mouse-only
 *          tooltip. Targets are 32 px on a desktop and 40 px on a phone.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { DOT_TONE } from '../../lib/chipTone'

export interface StatLineItem {
  key: string
  label: string
  value: ReactNode
  /** A coloured dot before the label: the tone's hue (ADR 0077 labels are a dot and a word). */
  dot?: keyof typeof DOT_TONE
  /** The value's ink when it needs you (e.g. `text-danger-foreground`). Default `text-fg`. */
  valueClassName?: string
  /** The tile's old sub-line: hover text, and spoken after the value. */
  detail?: string
  /** A toggle that filters the page. */
  onClick?: () => void
  /** The toggle is on. */
  active?: boolean
  /** A link that opens a list. */
  to?: string
  /** The link's whole phrase ("Show the serious problems"), spoken after the value. */
  linkText?: string
  /** A small trailing mark (a sparkline, a ▲ change). */
  trailing?: ReactNode
  testId?: string
}

// `min-w-0 max-w-full` and the truncating label keep a long label inside a 320 px screen.
const HIT =
  'inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 text-left max-sm:min-h-10 hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60'

export function StatLine({
  items,
  label,
  lead,
  suffix,
  className = '',
  'data-testid': testId,
}: {
  items: readonly StatLineItem[]
  /** What the numbers are, for assistive tech ("Bugs by severity"). */
  label: string
  /** A short caption before the numbers ("Last 14 days, not fixed:"). */
  lead?: ReactNode
  /** A muted note after the numbers ("vs 1 Dec 16:28: same version"), instead of a paragraph of its own. */
  suffix?: ReactNode
  className?: string
  'data-testid'?: string
}) {
  // No numbers, no line: an empty list would still be announced.
  if (items.length === 0) return null
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-sm ${className}`} data-testid={testId}>
      {lead ? <span className="mr-1 text-xs text-fg-muted">{lead}</span> : null}
      <ul aria-label={label} className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
        {items.map((item, i) => (
          // The separator ends an item rather than starting the next, so a line
          // that wraps never begins with "·".
          <li key={item.key} className="inline-flex min-w-0 max-w-full items-center gap-x-1">
            <StatLineEntry item={item} />
            {i < items.length - 1 ? (
              <span aria-hidden="true" className="text-fg-faint">
                ·
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {suffix ? <span className="ml-1 min-w-0 text-xs text-fg-muted">{suffix}</span> : null}
    </div>
  )
}

function StatLineEntry({ item }: { item: StatLineItem }) {
  const body = (
    <>
      {item.dot ? <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT_TONE[item.dot]}`} /> : null}
      <span className="min-w-0 truncate text-fg-secondary" title={item.detail ? undefined : item.label}>
        {item.label}
      </span>
      <span className={`font-semibold tabular-nums ${item.valueClassName ?? 'text-fg'}`}>{item.value}</span>
      {item.trailing}
      {item.detail ? <span className="sr-only">. {item.detail}</span> : null}
    </>
  )
  if (item.to) {
    return (
      <Link to={item.to} title={item.detail} className={`${HIT} text-fg`} data-testid={item.testId}>
        {body}
        {item.linkText ? <span className="sr-only">. {item.linkText}</span> : null}
      </Link>
    )
  }
  if (item.onClick) {
    return (
      <button
        type="button"
        onClick={item.onClick}
        aria-pressed={item.active ?? false}
        title={item.detail}
        // The on state is an edge, as the severity tiles had (mushi-mushi/no-accent-for-selection).
        className={`${HIT} ${item.active ? 'bg-surface-overlay ring-2 ring-brand/60' : ''}`}
        data-testid={item.testId}
      >
        {body}
      </button>
    )
  }
  return (
    <span title={item.detail} className="inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 px-1.5 max-sm:min-h-10" data-testid={item.testId}>
      {body}
    </span>
  )
}
