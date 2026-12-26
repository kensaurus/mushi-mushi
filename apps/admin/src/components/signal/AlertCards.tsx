/**
 * FILE: apps/admin/src/components/signal/AlertCards.tsx
 * PURPOSE: "What needs you", worst first, as short cards (2026-11-18, generalised from the CI
 *          page's CiAlertStrip so every page leads with its problems the same way).
 *
 * Each card: a severity colour and shape (red ▲ critical, pulsing; amber ◆ serious), a short
 * label, the app it is about, a title that names the problem, one line of detail, one big
 * number with a small unit ("+17 min", "100 % fail"), and at most one action plus optional
 * icon links (an external log, the evidence on this page). Pointing at a card lights the same
 * thing across the page (components/signal/linkedHighlight); a click pins it, and the
 * "Pinned" trail says what is pinned (Escape clears).
 *
 * The caller ranks the alerts; this component only lays them out (three on a phone, `maxShown`
 * on a wide screen, "Show N more" for the rest).
 */

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { IconArrowRight, IconCheck, IconClose, IconExternalLink } from '../icons'
import { useLinked, usePinned, type HighlightKey } from './linkedHighlight'
import { StatusGlyph } from './StatusGlyph'
import { CARD_GRID } from '../../lib/pageLayout'

type SignalSeverity = 'critical' | 'serious'

interface SignalAlertAction {
  label: string
  /** In-app route (react-router). */
  to?: string
  /** External URL, new tab. */
  href?: string
  onClick?: () => void
}

export interface SignalAlert {
  id: string
  severity: SignalSeverity
  /** Short words for the severity: "Keeps failing", "Stale 14d". Critical cards say "Critical". */
  label: string
  /** The app it is about, when it is one app. */
  app?: string | null
  title: string
  detail: ReactNode
  metric: { value: string; unit: string }
  /** In a list of rows the number stands first: the title as it reads right after it. Default: `title`. */
  beside?: string
  /** Hovering the card lights these up across the page; the first is the one a click pins. */
  keys?: HighlightKey[]
  /** An external log or source (icon link). */
  href?: string | null
  hrefLabel?: string
  /** The evidence on this page or another view (icon link), e.g. `#checks-failing`. */
  jump?: string | null
  jumpLabel?: string
  /** The one thing to do about it. */
  action?: SignalAlertAction
}

/** A one-letter unit ("14d") sits tight to its number; a word unit ("4 hits") is spaced. */
const metricUnitSpaced = (unit: string) => unit.trim().length > 1

/** Cards on a narrow screen before "Show more". */
const SHOWN_NARROW = 3
/** "Show 2 more problems": the visible words lead the name (WCAG 2.5.3), the noun says what. */
const moreLabel = (n: number) => `Show ${n} more ${n === 1 ? 'problem' : 'problems'}`

// A link-styled button; on a touch screen it is a 44 px target (console polish 2026-11-22).
const MORE =
  'inline-flex items-center self-start text-2xs font-medium text-fg-secondary underline decoration-dotted underline-offset-2 hover:text-fg pointer-coarse:min-h-11 pointer-coarse:px-2'

export const SIGNAL_ICON_LINK =
  'inline-flex h-7 w-7 items-center justify-center rounded-sm border border-edge bg-surface-raised text-fg-secondary ' +
  'motion-safe:transition-transform motion-safe:duration-150 hover:-translate-y-px hover:border-accent hover:text-accent ' +
  'active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand'

const ACTION =
  'inline-flex h-7 items-center rounded-sm border border-edge bg-surface-raised px-2 text-2xs font-semibold text-fg ' +
  'motion-safe:transition-transform motion-safe:duration-150 hover:-translate-y-px hover:border-accent hover:text-accent ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand'

function ActionLink({ action }: { action: SignalAlertAction }) {
  if (action.to) {
    return (
      <Link to={action.to} className={ACTION} onClick={action.onClick}>
        {action.label}
      </Link>
    )
  }
  if (action.href) {
    return (
      <a href={action.href} target="_blank" rel="noopener noreferrer" className={ACTION} onClick={action.onClick}>
        {action.label}
      </a>
    )
  }
  return (
    <button type="button" className={ACTION} onClick={action.onClick}>
      {action.label}
    </button>
  )
}

function AlertCard({
  alert,
  index,
  narrowHidden,
  testIdPrefix,
  pinAlways,
}: {
  alert: SignalAlert
  index: number
  narrowHidden: boolean
  testIdPrefix: string
  pinAlways: boolean
}) {
  const keys = alert.keys ?? []
  const pinnable = pinAlways || keys.length > 0
  const link = useLinked(keys, keys[0] ?? alert.id, pinnable)
  const critical = alert.severity === 'critical'
  return (
    <li
      {...link}
      /* ADR 0099: a ruled cell, not a tinted card: the tone is the 2 px bar at its start. */
      className={`alert-cell ${link.className} ci-rise group relative flex min-w-0 flex-col gap-1 py-1.5 pr-2.5 pl-3.5 hover:bg-surface-hover ${pinnable ? 'cursor-pointer' : ''} ${narrowHidden ? 'hidden @xl:flex' : ''}`}
      style={{ animationDelay: `${index * 60}ms` }}
      data-testid={`${testIdPrefix}-alert-${alert.id}`}
      data-severity={alert.severity}
    >
      <span className={`absolute inset-y-0 left-0 w-0.5 ${critical ? 'bg-danger' : 'bg-warn'}`} aria-hidden="true" data-alert-rule="" />
      <span className="flex items-center gap-1.5">
        <StatusGlyph tone={critical ? 'danger' : 'warn'} pulse={critical} />
        <span className={`text-2xs font-semibold ${critical ? 'text-danger-foreground' : 'text-warn-foreground'}`}>
          {critical ? 'Critical' : alert.label}
        </span>
        {alert.app && <span className="ml-auto truncate text-3xs font-medium text-fg-secondary">{alert.app}</span>}
      </span>
      {pinnable ? (
        <button
          type="button"
          className="text-left text-sm leading-snug font-bold text-fg focus-visible:outline-none focus-visible:underline"
          aria-pressed={link['data-pinned'] ?? false}
          title="Pin: light this up across the page"
        >
          {alert.title}
        </button>
      ) : (
        <span className="text-sm leading-snug font-bold text-fg">{alert.title}</span>
      )}
      <span className="text-xs leading-snug text-fg-secondary">{alert.detail}</span>
      <span className="mt-auto flex items-end justify-between gap-2 pt-1">
        <span className="leading-none">
          <span className="text-lg font-bold text-fg tabular-nums">{alert.metric.value}</span>
          {/* A word unit is its own word ("4 hits"); a margin alone read "4hits" to a screen reader. */}
          <span className={`${metricUnitSpaced(alert.metric.unit) ? '' : 'ml-0.5 '}text-2xs font-semibold text-fg-secondary`}>
            {metricUnitSpaced(alert.metric.unit) ? ` ${alert.metric.unit}` : alert.metric.unit}
          </span>
        </span>
        <span className="flex gap-1" onClick={(e) => e.stopPropagation()}>
          {alert.action && <ActionLink action={alert.action} />}
          {alert.href && (
            <a
              href={alert.href}
              target="_blank"
              rel="noopener noreferrer"
              className={SIGNAL_ICON_LINK}
              aria-label={alert.hrefLabel ?? 'Open the source'}
              title={alert.hrefLabel ?? 'Open the source'}
            >
              <IconExternalLink size={13} />
            </a>
          )}
          {alert.jump && (
            <a href={alert.jump} className={SIGNAL_ICON_LINK} aria-label={alert.jumpLabel ?? 'Show the evidence'} title={alert.jumpLabel ?? 'Show the evidence'}>
              <IconArrowRight size={13} className="rotate-90" />
            </a>
          )}
        </span>
      </span>
    </li>
  )
}

/** The same problem as one line of a list: mark, how much and of what, why, what to do. */
function AlertRow({ alert, narrowHidden, testIdPrefix, pinAlways }: { alert: SignalAlert; narrowHidden: boolean; testIdPrefix: string; pinAlways: boolean }) {
  const keys = alert.keys ?? []
  const pinnable = pinAlways || keys.length > 0
  const link = useLinked(keys, keys[0] ?? alert.id, pinnable)
  const critical = alert.severity === 'critical'
  const word = critical ? 'Critical' : alert.label
  // In a narrow row the number is the first line, with the one button at its end; two buttons get a line of their own.
  const many = [alert.action, alert.href, alert.jump].filter(Boolean).length > 1
  return (
    <li
      {...link}
      className={`${link.className} flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 py-2 hover:bg-surface-hover ${pinnable ? 'cursor-pointer' : ''} ${narrowHidden ? 'hidden @xl:flex' : ''}`}
      data-testid={`${testIdPrefix}-alert-${alert.id}`}
      data-severity={alert.severity}
    >
      <StatusGlyph tone={critical ? 'danger' : 'warn'} pulse={critical} className={critical ? 'mt-0.5 size-4!' : 'mt-1 ml-0.5 mr-0.5'} />
      {/* The number leads its own sentence: at the far end of the row it had to be guessed what it counts. */}
      <span className="w-21 shrink-0 @max-xl:w-auto @max-xl:min-w-0 @max-xl:flex-1 leading-snug whitespace-nowrap text-fg">
        <span className={`font-semibold tabular-nums ${critical ? 'text-lg' : 'text-base'}`}>{alert.metric.value}</span>
        <span className="text-sm text-fg-secondary"> {alert.metric.unit}</span>
      </span>
      <div className="min-w-0 flex-1 basis-48 @max-xl:order-1 @max-xl:basis-full @max-xl:pl-7">
        <div className="flex flex-wrap items-baseline gap-x-2">
        {pinnable ? (
          <button type="button" className={`text-left leading-snug text-fg focus-visible:underline focus-visible:outline-none ${critical ? 'text-base font-semibold' : 'text-sm font-medium'}`} aria-pressed={link['data-pinned'] ?? false} title="Pin: light this up across the page">
            {alert.beside ?? alert.title}
          </button>
        ) : (
          <span className={`leading-snug text-fg ${critical ? 'text-base font-semibold' : 'text-sm font-medium'}`}>{alert.beside ?? alert.title}</span>
        )}
        <span className={`text-xs font-semibold whitespace-nowrap ${critical ? 'text-danger-foreground' : 'text-warn-foreground'}`}>{word}</span>
        </div>
        <div className="text-sm leading-snug text-fg-secondary">{alert.detail}</div>
      </div>
      <span className={`ml-auto flex shrink-0 justify-end gap-1 ${many ? '@max-xl:order-2' : ''}`} onClick={(e) => e.stopPropagation()}>
        {alert.action && <ActionLink action={alert.action} />}
        {alert.href && (
          <a href={alert.href} target="_blank" rel="noopener noreferrer" className={SIGNAL_ICON_LINK} aria-label={alert.hrefLabel ?? 'Open the source'} title={alert.hrefLabel ?? 'Open the source'}>
            <IconExternalLink size={13} />
          </a>
        )}
        {alert.jump && <a href={alert.jump} className={ACTION}>{alert.jumpLabel ?? 'Show the evidence'}</a>}
      </span>
    </li>
  )
}

export interface AlertCardsProps {
  alerts: readonly SignalAlert[]
  /** Shown (green ●) when there is nothing to flag. Null renders nothing instead. */
  emptyText: ReactNode | null
  /** The section's accessible name. */
  label?: string
  /** Cards on a wide screen before "Show more". */
  maxShown?: number
  /** Cards shown on a narrow screen before "Show N more" (default 3). */
  narrowShown?: number
  /** Widest grid: 3 columns (most pages) or 6 (the CI page's full-width strip). */
  columns?: 3 | 6
  /** One problem per line instead of cards: no holes when their details differ in height. */
  rows?: boolean
  /** Prefix for data-testid: `<prefix>-alerts`, `<prefix>-alert-<id>`, `<prefix>-pinned`. */
  testIdPrefix?: string
  /** A readable name for a pinned highlight key (the "Pinned" trail). */
  keyLabel?: (key: HighlightKey) => string
  /** Let a card with no keys pin by its id (the CI page's behaviour before the kit). */
  pinWithoutKeys?: boolean
  /** Draw the "Pinned" trail here (default). Off for a second strip on the same page, so it shows once. */
  showPinned?: boolean
}

export function AlertCards({
  alerts,
  emptyText,
  label = 'What needs attention',
  maxShown = 3,
  narrowShown = SHOWN_NARROW,
  columns = 3,
  rows = false,
  testIdPrefix = 'signal',
  keyLabel,
  pinWithoutKeys = false,
  showPinned = true,
}: AlertCardsProps) {
  const [all, setAll] = useState(false)
  const { pinned, clear } = usePinned()
  const shown = all ? alerts : alerts.slice(0, maxShown)
  const critical = alerts.filter((a) => a.severity === 'critical').length
  // The page's card grid (ADR 0125), so a card list under these cards lines up with them.
  // Four cards stand two by two, or four in a row: three and one left a hole (review 2026-12-23).
  const four = Math.min(shown.length, maxShown) === 4 && !all
  const grid = four ? 'grid grid-cols-1 gap-x-4 gap-y-2 @xl:grid-cols-2 @min-[80rem]:grid-cols-4' : columns === 6 ? `${CARD_GRID} @min-[96rem]:grid-cols-6` : CARD_GRID

  if (alerts.length === 0 && emptyText == null && !(pinned && showPinned)) return null

  return (
    <section aria-label={label} className="flex flex-col gap-2" data-testid={`${testIdPrefix}-alerts`}>
      {alerts.length === 0 ? (
        emptyText != null && (
          <p className="ci-rise page-block flex items-center gap-2 text-sm font-semibold text-fg" role="status">
            <IconCheck size={15} className="text-ok" />
            {emptyText}
          </p>
        )
      ) : (
        <>
          <h2 className="sr-only">
            {alerts.length} problem{alerts.length === 1 ? '' : 's'}, {critical} critical
          </h2>
          {/* The worst three on a phone, `maxShown` on a wide screen, so the page itself is still in view. */}
          <div className="@container flex flex-col gap-2">
            <ul className={rows ? 'divide-y divide-rule-subtle' : grid}>
              {shown.map((a, i) => rows ? (
                <AlertRow key={a.id} alert={a} narrowHidden={!all && i >= narrowShown} testIdPrefix={testIdPrefix} pinAlways={pinWithoutKeys} />
              ) : (
                <AlertCard key={a.id} alert={a} index={i} narrowHidden={!all && i >= narrowShown} testIdPrefix={testIdPrefix} pinAlways={pinWithoutKeys} />
              ))}
            </ul>
            {!all && alerts.length > narrowShown && (
              <button type="button" className={`${MORE} @xl:hidden`} aria-label={moreLabel(alerts.length - narrowShown)} onClick={() => setAll(true)}>
                Show {alerts.length - narrowShown} more
              </button>
            )}
            {!all && alerts.length > maxShown && (
              <button type="button" className={`${MORE} hidden @xl:inline-flex`} aria-label={moreLabel(alerts.length - maxShown)} onClick={() => setAll(true)}>
                Show {alerts.length - maxShown} more
              </button>
            )}
            {all && alerts.length > Math.min(narrowShown, maxShown) && (
              <button type="button" className={MORE} onClick={() => setAll(false)}>
                Show the worst only
              </button>
            )}
          </div>
        </>
      )}
      {pinned && showPinned && (
        <p
          className="ci-rise flex items-center gap-2 border-l-2 border-accent py-1 pl-2.5 text-xs"
          aria-live="polite"
          data-testid={`${testIdPrefix}-pinned`}
        >
          <span className="text-xs font-semibold text-accent-foreground">Pinned</span>
          <span className="font-semibold text-fg">{keyLabel ? keyLabel(pinned) : pinned}</span>
          <span className="text-fg-secondary">is lit up in every panel below · Esc to clear</span>
          <button type="button" onClick={clear} className={`${SIGNAL_ICON_LINK} ml-auto h-6 w-6`} aria-label="Unpin" title="Unpin">
            <IconClose size={12} />
          </button>
        </p>
      )}
    </section>
  )
}
