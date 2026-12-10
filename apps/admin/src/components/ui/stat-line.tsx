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
import { Link, useLocation } from 'react-router-dom'
import { DOT_TONE } from '../../lib/chipTone'
import { statLinkLabel } from '../../lib/statCardLinks'
import { FreshnessPill, type SectionFreshness } from './layout'
import type { MetricTooltipData } from './metrics'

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
  suffixTitle,
  className = '',
  'data-testid': testId,
}: {
  items: readonly StatLineItem[]
  /** What the numbers are, for assistive tech ("Bugs by severity"). */
  label: string
  /** A short caption before the numbers ("Last 14 days, not fixed:"). */
  lead?: ReactNode
  /** A muted note after the numbers ("vs 1 Dec 16:28: same version"), instead of a paragraph of its own.
   *  It takes the rest of the line, cut at the edge with `suffixTitle` on hover; on a narrow screen it wraps under. */
  suffix?: ReactNode
  /** The suffix's whole text, for hover when it is cut. */
  suffixTitle?: string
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
      {suffix ? (
        <span className="ml-1 min-w-48 flex-1 truncate text-xs text-fg-muted" title={suffixTitle}>
          {suffix}
        </span>
      ) : null}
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

/* ── Stat cells ────────────────────────────────────────────────────────── */

const CELL =
  'flex h-full min-w-0 flex-col justify-center gap-0.5 px-3 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/60'

/**
 * A page's key numbers as a strip of cells (owner, 2026-12-10: "summary numbers in plain text").
 * The same items as StatLine, drawn number first: the value bold and tabular, the label small
 * under it, cells split by hairlines and spread over the width. No box, no tile height: one
 * 44 px band. A cell that filters is a toggle, one that opens a list is a link, as in StatLine.
 */
export function StatCells({
  items,
  label,
  className = '',
  'data-testid': testId,
}: {
  items: readonly StatLineItem[]
  /** What the numbers are, for assistive tech. */
  label: string
  className?: string
  'data-testid'?: string
}) {
  if (items.length === 0) return null
  return (
    // The wrapper hides each row's first left rule and the first row's top rule, so only the
    // lines between cells show, however the cells wrap.
    <div className={`min-w-0 overflow-hidden border-y border-rule-subtle ${className}`} data-testid={testId} data-stat-cells="">
      <ul aria-label={label} className="-ml-px -mt-px grid min-w-0 grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
        {items.map((item) => (
          <li key={item.key} className="min-w-0 border-l border-t border-rule-subtle">
            <StatCell item={item} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function StatCell({ item }: { item: StatLineItem }) {
  const body = (
    <>
      {/* A number is large; a short phrase ("2 need work · 1 good") steps down a size and wraps rather than being cut. */}
      <span className={`flex min-w-0 flex-wrap items-baseline gap-1 font-bold leading-tight tabular-nums wrap-break-word ${typeof item.value === 'string' && item.value.length > 8 ? 'text-sm' : 'text-lg'} ${item.valueClassName ?? 'text-fg'}`}>
        {item.value}
        {item.trailing}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-2xs text-fg-secondary">
        {item.dot ? <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT_TONE[item.dot]}`} /> : null}
        <span className="min-w-0 truncate" title={item.detail ? undefined : item.label}>
          {item.label}
        </span>
      </span>
      {item.detail ? <span className="sr-only">. {item.detail}</span> : null}
    </>
  )
  if (item.to) {
    return (
      <Link to={item.to} title={item.detail} className={`${CELL} hover:bg-surface-overlay`} data-testid={item.testId}>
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
        className={`${CELL} w-full hover:bg-surface-overlay ${item.active ? 'bg-surface-overlay ring-2 ring-inset ring-brand/60' : ''}`}
        data-testid={item.testId}
      >
        {body}
      </button>
    )
  }
  return (
    <span title={item.detail} className={CELL} data-testid={item.testId}>
      {body}
    </span>
  )
}

/* ── From tiles to a line ──────────────────────────────────────────────── */

/** What a `StatCard` was given, so a page moves from tiles to a line without restating it. */
export interface StatTileLike {
  key: string
  label: string
  value: ReactNode
  /** The tile's value ink (`text-danger`, `text-warn`, `text-ok`, `text-info`): becomes the item's dot. */
  accent?: string
  detail?: string
  tooltip?: string | MetricTooltipData
  to?: string
}

const ACCENT_DOT: Record<string, keyof typeof DOT_TONE> = {
  'text-danger': 'danger',
  'text-warn': 'warn',
  'text-ok': 'ok',
  'text-info': 'info',
}

/** A structured tile tooltip as one plain sentence for hover and screen readers. */
function metricTooltipText(tooltip: string | MetricTooltipData | undefined): string | undefined {
  if (!tooltip) return undefined
  if (typeof tooltip === 'string') return tooltip
  return [...tooltip.sections.map((s) => `${s.label}: ${s.body}`), tooltip.callout?.text].filter(Boolean).join(' ')
}

/**
 * Tiles' props as StatLine items: the accent is a dot (the value stays body ink,
 * readable at 14 px), the sub-line and the tooltip are the hover and spoken
 * text, and a linked tile is a link that says where it goes, as StatCard did.
 */
export function useStatLineItems(tiles: readonly StatTileLike[]): StatLineItem[] {
  const { pathname, search } = useLocation()
  return tiles.map((t) => ({
    key: t.key,
    label: t.label,
    value: t.value,
    dot: t.accent ? ACCENT_DOT[t.accent] : undefined,
    detail: [t.detail, metricTooltipText(t.tooltip)].filter(Boolean).join(' — ') || undefined,
    to: t.to,
    linkText: t.to ? statLinkLabel(t.to, `${pathname}${search}`) : undefined,
    testId: `stat-${t.key}`,
  }))
}

/**
 * A page's snapshot as one line: its name, its numbers and how fresh they are,
 * with no card around them (ADR 0081). It replaces `Section` + `MetricStrip` +
 * `StatCard` tiles on pages that only state a few numbers.
 */
export function StatLineSection({
  title,
  items,
  freshness,
  className = '',
  'data-testid': testId,
}: {
  title: string
  items: readonly StatLineItem[]
  freshness?: SectionFreshness
  className?: string
  'data-testid'?: string
}) {
  if (items.length === 0) return null
  return (
    // Top-aligned: when the numbers wrap to a second line, the name and the pill stay on the first.
    <section aria-label={title} className={`flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 ${className}`} data-testid={testId}>
      <h2 className="inline-flex min-h-8 items-center text-sm font-semibold text-fg max-sm:min-h-10">{title}</h2>
      <StatLine label={title} items={items} className="min-w-0 flex-1 max-sm:basis-full max-sm:order-last" />
      {freshness ? (
        <span className="inline-flex min-h-8 items-center max-sm:min-h-10 sm:ml-auto">
          <FreshnessPill {...freshness} />
        </span>
      ) : null}
    </section>
  )
}

