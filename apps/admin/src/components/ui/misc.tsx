import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { pctToneClass } from '../../lib/tokens';
import { Btn } from './forms';
import { Card } from './layout';
import { RelativeTime } from './metrics';
import { shouldTooltipNowrap, tooltipLayoutClasses } from './tooltip-layout';
import { TOOLTIP_POPOVER_SHELL } from '../../lib/pageHelpSurfaces';
import { CHIP_TONE, GLYPH_TONE } from '../../lib/chipTone'
import { InsideCardContext, useInsideCard } from '../../lib/insideCard'
import { asUserRetry } from '../../lib/userRetry'
import { humanizeApiError, parsePageDataError } from '../../lib/humanizeApiError'
import { Sign } from '../signal/Sign'
import { StatusGlyph } from '../signal/StatusGlyph'


/* ── FilterChip ─────────────────────────────────────────────────────────── */

export type FilterChipTone = 'default' | 'brand' | 'ok' | 'warn' | 'danger' | 'info'

interface FilterChipProps {
  label: string
  /** Live count shown next to the label — skipped when undefined so the
   *  chip can be used as a plain toggle (e.g. "Only mine"). */
  count?: number | null
  active: boolean
  onClick: () => void
  tone?: FilterChipTone
  /** Optional hover tooltip. */
  hint?: string
  /** Icon rendered left of the label. */
  icon?: ReactNode
  /** `lg` — 44px touch target + rounded-lg (Connect client picker). */
  size?: 'sm' | 'lg'
  /** Use radio semantics inside a `role="group"` picker rail. */
  selectionRole?: 'toggle' | 'radio'
}

const CHIP_ACTIVE: Record<FilterChipTone, string> = {
  default: 'bg-surface-overlay text-fg border-fg-faint/40',
  brand:   CHIP_TONE.brand,
  ok:      CHIP_TONE.ok,
  warn:    CHIP_TONE.warn,
  danger:  CHIP_TONE.danger,
  info:    CHIP_TONE.info,
}

const CHIP_IDLE: Record<FilterChipTone, string> = {
  default: 'text-fg-secondary hover:text-fg hover:bg-surface-overlay/60 border-edge/60',
  brand:   'text-fg-secondary hover:text-brand hover:bg-brand/10 border-edge/60',
  ok:      'text-fg-secondary hover:text-ok hover:bg-ok-muted/60 border-edge/60',
  warn:    'text-fg-secondary hover:text-warn hover:bg-warn-muted/60 border-edge/60',
  danger:  'text-fg-secondary hover:text-danger hover:bg-danger/10 border-edge/60',
  info:    'text-fg-secondary hover:text-info hover:bg-info-muted/60 border-edge/60',
}

/**
 * Pill-shaped toggle button for a single-value filter. Stackable with
 * siblings to form a horizontal chip rail (e.g. the Reports quick filter
 * row showing "All · New 12 · Triaged 3 · …").
 *
 * Use `tone` to match the underlying semantic — warn for "needs
 * triage", ok for "resolved", danger for "failed". `active=true` locks
 * the chip into the tone colour so the user always sees which filter
 * is on, even at a glance.
 */
export function FilterChip({
  label,
  count,
  active,
  onClick,
  tone = 'default',
  hint,
  icon,
  size = 'sm',
  selectionRole = 'toggle',
}: FilterChipProps) {
  const classes = active ? CHIP_ACTIVE[tone] : CHIP_IDLE[tone]
  const sizeClasses =
    size === 'lg'
      ? 'min-h-[44px] rounded-lg px-3 py-2 text-xs'
      : 'min-h-6 pointer-coarse:min-h-8 phone:min-h-10 rounded-sm px-2 py-0.5 text-2xs'
  const ariaProps =
    selectionRole === 'radio'
      ? { role: 'radio' as const, 'aria-checked': active }
      : { 'aria-pressed': active }

  return (
    <button
      type="button"
      onClick={onClick}
      {...ariaProps}
      title={hint}
      className={`inline-flex min-w-0 items-center gap-1.5 border font-medium motion-safe:transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${sizeClasses} ${classes}`}
    >
      {icon && <span aria-hidden className="inline-flex items-center">{icon}</span>}
      <span>{label}</span>
      {/* null = the count is still loading: keep the badge's width, so the
          chip does not widen and wrap the row when the number lands (Bugs
          quick filters, layout shift 0.244, 2026-10-24). */}
      {count === null && (
        <span aria-hidden="true" className="inline-flex min-w-4 rounded-xs px-1 tabular-nums text-3xs font-semibold leading-tight bg-surface-raised/40">
          {/* As wide as a two-digit count, the common case: a 16px blank was
              2px narrower per chip and the row still wrapped (measured after
              PR 672, 2026-10-24). */}
          <span className="invisible">00</span>
        </span>
      )}
      {typeof count === 'number' && (
        <span
          className={`inline-flex min-w-[1rem] justify-center rounded-xs px-1 tabular-nums text-3xs font-semibold leading-tight ${
            active ? 'bg-fg/10' : 'bg-surface-raised/70'
          }`}
          role="img"
          aria-label={`${count} results`}
        >
          {/* The exact count up to 99,999: "All 999+" beside "2115 total" read as a
              different number (2026-11-16). */}
          {count > 99_999 ? '99k+' : count.toLocaleString('en-US')}
        </span>
      )}
    </button>
  )
}

/* ── DisclosurePanel ────────────────────────────────────────────────────── */

interface DisclosurePanelProps {
  title: ReactNode
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
  /** Trailing affordance beside the title (status dots, badges). */
  trailing?: ReactNode
}

/**
 * A panel that opens (ADR 0147): closed, one line with its name and a chevron. Inside another
 * panel it draws nothing but a hairline.
 */
export function DisclosurePanel({
  title,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  children,
  trailing,
}: DisclosurePanelProps) {
  const nested = useInsideCard()
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const open = controlledOpen ?? internalOpen
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }

  return (
    <div className={nested ? 'layout-nested border-t border-rule-subtle py-2' : 'layout-section'}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group/disclosure flex min-h-6 w-full items-center justify-between gap-3 rounded-sm text-left text-sm font-medium text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none max-sm:min-h-10"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 underline-offset-2 group-hover/disclosure:underline">
          {title}
          {trailing}
        </span>
        <span className="shrink-0 text-fg-muted" aria-hidden>
          {open ? (
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M2.5 7.5L6 4l3.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M2.5 4.5L6 8l3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
      </button>
      {open && (
        // The panel is the surface: a readout's rows and blocks inside it draw no box of their own (ADR 0081).
        <div className="mt-3 border-t border-rule-subtle pt-3">
          <InsideCardContext.Provider value>{children}</InsideCardContext.Provider>
        </div>
      )}
    </div>
  )
}

/* ── Skeleton placeholder ──────────────────────────────────────────────── */

export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <div className={`motion-safe:animate-pulse rounded-sm bg-surface-overlay ${className}`} />
  )
}

/* ── ResultChip — persistent inline feedback for Test/Run/Trigger ───────────
 *
 * After clicking a "Test" or "Run" or "Trigger" button, the user needs a
 * sticky receipt: did it work, when did it run, what was the response.
 * Toasts disappear; this stays put next to the button until the next run.
 *
 * Tones map directly to status semantics so the chip can be passed a single
 * tone prop and never needs to think about colour. microinteraction.
 */

export type ResultChipTone = 'idle' | 'running' | 'success' | 'error' | 'info'

interface ResultChipProps {
  tone: ResultChipTone
  children: ReactNode
  /** Optional ISO timestamp, rendered as relative time after the message. */
  at?: string | null
  className?: string
}

// A result is a status line: the glyph in its tone and the words, no tinted box (ADR 0077).
// An error keeps its red ink so it is read first.
const RESULT_CHIP_CLS: Record<ResultChipTone, string> = {
  idle: 'text-fg-muted',
  running: 'text-fg-secondary font-medium',
  success: 'text-fg-secondary font-medium',
  error: 'text-danger-foreground font-medium',
  info: 'text-fg-secondary font-medium',
}

const RESULT_CHIP_GLYPH_TONE: Record<ResultChipTone, string> = {
  idle: GLYPH_TONE.neutral,
  running: GLYPH_TONE.info,
  success: GLYPH_TONE.ok,
  error: GLYPH_TONE.danger,
  info: GLYPH_TONE.info,
}

const RESULT_CHIP_GLYPH: Record<ResultChipTone, string> = {
  idle: '·',
  running: '…',
  success: '✓',
  error: '✕',
  info: 'i',
}

export function ResultChip({ tone, children, at, className = '' }: ResultChipProps) {
  const isRunning = tone === 'running'
  return (
    <span
      role="status"
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      className={`inline-flex items-center gap-1.5 py-px text-2xs leading-tight motion-safe:animate-mushi-fade-in ${RESULT_CHIP_CLS[tone]} ${className}`}
    >
      <span
        aria-hidden="true"
        className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full text-3xs font-bold ${RESULT_CHIP_GLYPH_TONE[tone]} ${
          isRunning ? 'motion-safe:animate-spin' : ''
        }`}
      >
        {isRunning ? '↻' : <Sign char={RESULT_CHIP_GLYPH[tone]} />}
      </span>
      <span className="min-w-0 truncate">{children}</span>
      {at && (
        <span className="text-fg-faint ml-0.5">
          · <RelativeTime value={at} />
        </span>
      )}
    </span>
  )
}

/* ── Pct — color-graded percentage number ───────────────────────────────
 *
 * Replaces the `{value.toFixed(1)}%` sprawl across Health / Judge / Billing
 * with a single primitive that picks a semantic text colour from the value
 * itself. Two flavours:
 *
 *   <Pct value={errorPct} direction="lower-better" />  // 0.9 % → green
 *   <Pct value={successPct} direction="higher-better" /> // 99 % → green
 *
 * By convention `value` is already in 0–100 space so the component doesn't
 * have to guess at fractions vs percentages. Pass `fraction` when your input
 * is a 0–1 ratio so we save callers the `* 100` dance.
 *
 * Accepts an optional `hint` that becomes a native tooltip — critical for
 * progressive disclosure where the number itself is terse but the full
 * semantic ("Rolling 7 d error rate across all LLM calls") lives in the
 * hover card.
 */

interface PctProps {
  value: number | null | undefined
  /** `higher-better` (default) for success/quality. `lower-better` for error rate. */
  direction?: 'higher-better' | 'lower-better'
  /** Digits after the decimal point. Default 1 for sub-percent precision. */
  precision?: number
  /** Pre-scale the input from 0–1 to 0–100 (e.g. Judge avg_score). */
  fraction?: boolean
  /** Native tooltip — tooltip content visible on hover/focus. */
  hint?: string
  className?: string
}

export function Pct({
  value,
  direction = 'higher-better',
  precision = 1,
  fraction = false,
  hint,
  className = '',
}: PctProps) {
  const pct = value == null || Number.isNaN(value) ? null : fraction ? value * 100 : value
  const toneClass = pctToneClass(pct, direction)
  const display = pct == null ? '—' : `${pct.toFixed(precision)}%`
  return (
    <span
      className={`tabular-nums ${toneClass} ${className}`}
      title={hint}
      aria-label={hint ? `${display}, ${hint}` : undefined}
    >
      {display}
    </span>
  )
}



/* ── Tooltip ───────────────────────────────────────────────────────────── */

type TooltipSide = 'top' | 'bottom' | 'left' | 'right' | 'auto'

interface TooltipProps {
  content: ReactNode
  children: ReactNode
  side?: TooltipSide
  /** When omitted, plain strings wrap once they exceed ~48 chars or read like sentences. */
  nowrap?: boolean
  /** Render in document.body so tips escape overflow:hidden ancestors (e.g. React Flow). */
  portal?: boolean
  /** Extra classes applied to the anchor wrapper span — use `w-full` or `flex` to prevent
   *  the default `inline-flex` from collapsing children that rely on `w-full` to fill
   *  their parent's width (e.g. RecencyHeatLabel inside a flex-col container). */
  className?: string
  /**
   * A tap or click opens it at once and keeps it open until a tap elsewhere or Escape (review
   * 2026-12-16: an (i) was hover-only, and a phone has no hover; iOS does not focus a tapped button).
   */
  tapToOpen?: boolean
}

const TOOLTIP_SURFACE =
  `px-3 py-2.5 text-2xs rounded-md pointer-events-none tooltip-enter ${TOOLTIP_POPOVER_SHELL}`

const TOOLTIP_VIEWPORT_PAD = 12
const TOOLTIP_GAP = 8

function clamp(n: number, min: number, max: number) {
  return Math.min(Math.max(n, min), max)
}

function resolveTooltipSide(
  preferred: TooltipSide,
  anchor: DOMRect,
  tipW: number,
  tipH: number,
): 'top' | 'bottom' | 'left' | 'right' {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const space = {
    top: anchor.top - TOOLTIP_VIEWPORT_PAD,
    bottom: vh - anchor.bottom - TOOLTIP_VIEWPORT_PAD,
    left: anchor.left - TOOLTIP_VIEWPORT_PAD,
    right: vw - anchor.right - TOOLTIP_VIEWPORT_PAD,
  }

  const fits = (side: 'top' | 'bottom' | 'left' | 'right') => {
    if (side === 'top') return space.top >= tipH + TOOLTIP_GAP
    if (side === 'bottom') return space.bottom >= tipH + TOOLTIP_GAP
    if (side === 'left') return space.left >= tipW + TOOLTIP_GAP
    return space.right >= tipW + TOOLTIP_GAP
  }

  if (preferred === 'auto') {
    /** Sidebar chrome (~240px) — prefer opening tips into the main canvas. */
    const inLeftChrome = anchor.right <= 280
    const ranked: Array<{ side: 'top' | 'bottom' | 'left' | 'right'; score: number }> = [
      { side: 'top', score: space.top },
      { side: 'bottom', score: space.bottom },
      { side: 'right', score: space.right + (inLeftChrome ? 10_000 : 0) },
      { side: 'left', score: space.left },
    ]
    const viable = ranked.filter((c) => fits(c.side)).sort((a, b) => b.score - a.score)
    if (viable[0]) return viable[0].side
    return ranked.sort((a, b) => b.score - a.score)[0]?.side ?? 'top'
  }

  if (preferred === 'top' && !fits('top') && fits('bottom')) return 'bottom'
  if (preferred === 'bottom' && !fits('bottom') && fits('top')) return 'top'
  if (preferred === 'left' && !fits('left') && fits('right')) return 'right'
  if (preferred === 'right' && !fits('right') && fits('left')) return 'left'

  if (preferred === 'top' || preferred === 'bottom') return preferred
  return preferred
}

function computeTooltipPortalPosition(
  anchor: DOMRect,
  tipW: number,
  tipH: number,
  preferred: TooltipSide,
): { left: number; top: number; resolvedSide: 'top' | 'bottom' | 'left' | 'right' } {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const resolvedSide = resolveTooltipSide(preferred, anchor, tipW, tipH)

  let left = 0
  let top = 0

  switch (resolvedSide) {
    case 'top':
      top = anchor.top - TOOLTIP_GAP - tipH
      left = anchor.left + anchor.width / 2 - tipW / 2
      break
    case 'bottom':
      top = anchor.bottom + TOOLTIP_GAP
      left = anchor.left + anchor.width / 2 - tipW / 2
      break
    case 'left':
      left = anchor.left - TOOLTIP_GAP - tipW
      top = anchor.top + anchor.height / 2 - tipH / 2
      break
    case 'right':
      left = anchor.right + TOOLTIP_GAP
      top = anchor.top + anchor.height / 2 - tipH / 2
      break
  }

  if (resolvedSide === 'top' || resolvedSide === 'bottom') {
    left = clamp(left, TOOLTIP_VIEWPORT_PAD, vw - tipW - TOOLTIP_VIEWPORT_PAD)
    top = clamp(top, TOOLTIP_VIEWPORT_PAD, vh - tipH - TOOLTIP_VIEWPORT_PAD)
  } else {
    top = clamp(top, TOOLTIP_VIEWPORT_PAD, vh - tipH - TOOLTIP_VIEWPORT_PAD)
    left = clamp(left, TOOLTIP_VIEWPORT_PAD, vw - tipW - TOOLTIP_VIEWPORT_PAD)
  }

  return { left, top, resolvedSide }
}

export function Tooltip({
  content,
  children,
  side = 'auto',
  nowrap,
  portal = true,
  className,
  tapToOpen = false,
}: TooltipProps) {
  const resolvedNowrap = shouldTooltipNowrap(content, nowrap)
  const [hovered, setVisible] = useState(false)
  const [pinned, setPinned] = useState(false)
  const visible = hovered || pinned
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const anchorRef = useRef<HTMLSpanElement>(null)
  const tooltipRef = useRef<HTMLSpanElement>(null)
  const [portalStyle, setPortalStyle] = useState<React.CSSProperties>({})

  const updatePortalPosition = useCallback(() => {
    const el = anchorRef.current
    const tip = tooltipRef.current
    if (!el) return
    const anchor = el.getBoundingClientRect()
    const tipW = tip?.offsetWidth ?? 0
    const tipH = tip?.offsetHeight ?? 0
    const { left, top } = computeTooltipPortalPosition(
      anchor,
      tipW || 200,
      tipH || 40,
      side,
    )
    setPortalStyle({
      position: 'fixed',
      left,
      top,
      zIndex: 10_000,
    })
  }, [side])

  const show = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    timeoutRef.current = setTimeout(() => {
      setVisible(true)
    }, 400)
  }
  const hide = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    timeoutRef.current = null
    setVisible(false)
  }

  useEffect(() => {
    return () => { if (timeoutRef.current) clearTimeout(timeoutRef.current) }
  }, [])

  // A pinned tip closes on a tap outside its anchor, or on Escape.
  useEffect(() => {
    if (!pinned) return
    const outside = (e: PointerEvent) => {
      if (anchorRef.current && e.target instanceof Node && anchorRef.current.contains(e.target)) return
      setPinned(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPinned(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [pinned])

  useLayoutEffect(() => {
    if (!visible || !portal) return
    updatePortalPosition()
    const raf1 = requestAnimationFrame(() => {
      updatePortalPosition()
      requestAnimationFrame(updatePortalPosition)
    })
    const reposition = () => updatePortalPosition()
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    const tip = tooltipRef.current
    let ro: ResizeObserver | undefined
    if (tip && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(reposition)
      ro.observe(tip)
    }
    return () => {
      cancelAnimationFrame(raf1)
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
      ro?.disconnect()
    }
  }, [visible, portal, content, updatePortalPosition])

  const resolvedSide =
    side === 'auto' ? 'top' : side

  const positions = {
    top: 'bottom-full left-1/2 -translate-x-1/2 mb-1.5',
    bottom: 'top-full left-1/2 -translate-x-1/2 mt-1.5',
    left: 'right-full top-1/2 -translate-y-1/2 mr-1.5',
    right: 'left-full top-1/2 -translate-y-1/2 ml-1.5',
  }

  const layoutClass = tooltipLayoutClasses(resolvedNowrap)
  const tooltipNode = visible ? (
    <span
      ref={portal ? tooltipRef : undefined}
      role="tooltip"
      style={portal ? portalStyle : undefined}
      className={
        portal
          ? `${TOOLTIP_SURFACE} ${layoutClass}`
          : `absolute ${positions[resolvedSide]} z-(--z-top) ${TOOLTIP_SURFACE} ${layoutClass}`
      }
    >
      {content}
    </span>
  ) : null

  return (
    <span
      ref={anchorRef}
      className={`relative inline-flex${className ? ` ${className}` : ''}`}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocusCapture={show}
      onBlurCapture={hide}
      onClick={tapToOpen ? () => { hide(); setPinned((p) => !p) } : undefined}
      data-tooltip=""
      data-tip-open={tapToOpen ? (visible ? 'true' : 'false') : undefined}
    >
      {children}
      {portal && tooltipNode && typeof document !== 'undefined'
        ? createPortal(tooltipNode, document.body)
        : tooltipNode}
    </span>
  )
}

/* ── Data cells (tables: models, tokens, money) ───────────────────────── */

/** Monospace pill for model ids, operation names, paths — keeps technical text grounded. */
export function CodeChip({
  children,
  className = '',
  title,
  maxWidthClass = 'max-w-[10rem]',
}: {
  children: ReactNode
  className?: string
  title?: string
  maxWidthClass?: string
}) {
  return (
    <code
      title={title}
      className={`inline-block truncate rounded-sm ${CHIP_TONE.neutral} px-1.5 py-px font-mono text-2xs leading-snug ${maxWidthClass} ${className}`}
    >
      {children}
    </code>
  )
}




export function DataTableHead({
  children,
  align = 'left',
  className = '',
}: {
  children: ReactNode
  align?: 'left' | 'right' | 'center'
  className?: string
}) {
  const alignClass =
    align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left'
  return (
    <th
      className={`px-3 py-2 text-2xs font-semibold text-fg-secondary ${alignClass} ${className}`}
    >
      {children}
    </th>
  )
}

export function DataTableCell({
  children,
  align = 'left',
  className = '',
}: {
  children: ReactNode
  align?: 'left' | 'right' | 'center'
  className?: string
}) {
  const alignClass =
    align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left'
  return (
    <td className={`px-3 py-1.5 align-middle ${alignClass} ${className}`}>
      {children}
    </td>
  )
}

/* ── Kbd (keyboard shortcut badge) ─────────────────────────────────────── */

// A key cap: raised surface, a 3:1 edge and a 2px bottom edge, so "Ctrl K"
// reads as keys and not as grey-highlighted text (2026-11-27).
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex items-center justify-center min-w-5 h-5 px-1 text-2xs font-mono font-semibold text-fg-secondary bg-surface-raised border border-b-2 border-neutral-edge rounded-sm">
      {children}
    </kbd>
  )
}

/* ── ErrorAlert ────────────────────────────────────────────────────────── */

interface ErrorAlertProps {
  /**
   * Short label that names *what* failed (e.g. "Couldn't create project").
   * Renders bold above the longer `message`. Optional so the legacy
   * single-message call sites keep working unchanged.
   */
  title?: string
  message?: string
  /**
   * Stable error code from the API (e.g. `NO_ORGANIZATION`). Surfaced as a
   * monospace caption so users can quote it in bug reports — beta users
   * who hit a rough edge are far more likely to ping the maintainer with
   * something we can grep for if the code is visible inline rather than
   * buried in DevTools network panel.
   */
  code?: string
  /** Failing endpoint path, e.g. `/v1/admin/portfolio`. */
  endpoint?: string
  /** Correlation id linking this UI error to backend logs / Sentry / Langfuse. */
  requestId?: string
  onRetry?: () => void
  /**
   * Inline recovery affordances rendered next to "Retry". Each entry
   * becomes a small ghost button that runs `onClick`. Use this for
   * context-aware paths out of the error (e.g. `NO_ORGANIZATION` →
   * "Create a team", `FORBIDDEN` → "Switch team"). Callers wire the
   * navigation themselves via `useNavigate` so this component stays
   * router-agnostic.
   */
  actions?: Array<{
    label: string
    onClick: () => void
    /** It opens another site: the button shows the external-link icon (ADR 0130). */
    external?: boolean
  }>
  children?: React.ReactNode
}

export function ErrorAlert({
  title,
  message = 'Something went wrong. Please try again.',
  code,
  endpoint,
  requestId,
  onRetry,
  actions,
  children,
}: ErrorAlertProps) {
  // A page read hands over "sentence (CODE)": the sentence is for the person, the code belongs in the small line.
  const parsed = parsePageDataError(message)
  const shownCode = code ?? parsed?.code
  // The browser's own words name a server nobody knows. Ours say what to do.
  const lost = /^(failed to fetch|load failed|networkerror when attempting to fetch resource\.?)\s*(\(|$)/i.test(message) ? humanizeApiError(message, shownCode ?? 'NETWORK_ERROR') : null
  const captionParts = [
    shownCode ? `code: ${shownCode}` : null,
    endpoint ? `endpoint: ${endpoint}` : null,
    requestId ? `request: ${requestId}` : null,
  ].filter(Boolean)

  return (
    <div role="alert" aria-live="polite">
    {/* An ordinary section: the alarm mark and the words say it, no tint and no stripe. */}
    <Card>
      <div className="flex items-start gap-2.5">
        <StatusGlyph tone="danger" className="mt-1" />
        <div className="min-w-0 flex-1 space-y-1">
          {title && <h4 className="text-sm font-semibold text-fg">{title}</h4>}
          <p className={`text-sm leading-relaxed ${title ? 'text-fg-secondary' : 'text-fg'}`}>{lost ? `${title ? '' : `${lost.title} `}${lost.hint}` : parsed?.message ?? message}</p>
          {captionParts.length > 0 && (
            <p className="font-mono text-2xs text-fg-secondary break-all">
              {captionParts.join(' · ')}
            </p>
          )}
          {children}
          {(onRetry || (actions && actions.length > 0)) && (
            <div className="mt-2 flex flex-wrap gap-2">
              {onRetry && (
                <Btn kind="bring" glyph="refresh" variant="ghost" size="sm" onClick={() => asUserRetry(onRetry)}>Retry</Btn>
              )}
              {actions?.map((a, i) => (
                <Btn
                  key={`${a.label}-${i}`}
                  kind="open"
                  external={a.external}
                  variant="ghost"
                  size="sm"
                  onClick={a.onClick}
                >
                  {a.label}
                </Btn>
              ))}
            </div>
          )}
        </div>
      </div>
    </Card>
    </div>
  )
}

/* ── Divider ───────────────────────────────────────────────────────────── */


