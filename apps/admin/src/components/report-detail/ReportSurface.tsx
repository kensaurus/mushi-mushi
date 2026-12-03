/**
 * FILE: apps/admin/src/components/report-detail/ReportSurface.tsx
 * PURPOSE: Primitive layout components reused across the report detail
 *   surface — ContainedBlock (tinted inset card), SignalChip (compact
 *   labelled badge), InlineProof (key-value label chip), ActionPill
 *   (CTA button/link chip), and ActionPillRow (flex row wrapper).
 *   Kept here so report-detail components don't import from the
 *   top-level ui barrel (no circular deps, easier to co-evolve).
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  confidenceBarTone,
  confidencePercent,
  confidenceTextTone,
  CONFIDENCE_SEGMENT_COUNT,
  confidenceSegmentFilled,
} from '../reports/reportMetricViz'
import { BADGE_DOT, BADGE_DOT_LABEL, BADGE_TAG, CHIP_TONE, DOT_TONE, isDotTone } from '../../lib/chipTone'

// ─── ContainedBlock ───────────────────────────────────────────
// Inset tinted card for contextual data blocks. Inside a `Card` it draws no
// box of its own (ADR 0081, owner 2026-12-02: "so much floating elements and
// containers"): a muted block is plain content, and a tinted one keeps its
// meaning as a thin rule in its hue at the left, with no fill.

type BlockTone = 'muted' | 'ok' | 'warn' | 'danger' | 'info' | 'brand' | 'neutral'

const BLOCK_TONE: Record<BlockTone, string> = {
  // ADR 0078: a quiet well on the page colour with a hairline, not a dark grey box with a heavy edge.
  muted:   'bg-surface border-edge-subtle',
  neutral: 'bg-surface border-edge-subtle',
  ok:      'bg-ok-muted border-ok/25',
  warn:    'bg-warn-muted border-warn/25',
  danger:  'bg-danger-muted border-danger/25',
  info:    'bg-info-muted border-info/25',
  brand:   'bg-brand-subtle border-brand/25',
}

// The rule a tinted block keeps inside a card; muted and neutral keep none.
const IN_CARD_RULE: Record<BlockTone, string> = {
  muted:   '',
  neutral: '',
  ok:      'border-l-2 border-ok/60 pl-3',
  warn:    'border-l-2 border-warn/60 pl-3',
  danger:  'border-l-2 border-danger/60 pl-3',
  info:    'border-l-2 border-info/60 pl-3',
  brand:   'border-l-2 border-brand/60 pl-3',
}

export interface ContainedBlockProps {
  children: ReactNode
  tone?: BlockTone
  /** Draw a frame (a code well that must read as one). Default: no frame (ADR 0099). */
  boxed?: boolean
  label?: string
  icon?: ReactNode
  className?: string
}

export function ContainedBlock({ children, tone = 'muted', label, icon, className = '', boxed }: ContainedBlockProps) {
  // ADR 0099: no well is a box, inside a card or out; a tinted one keeps its left rule.
  // Only an explicit `boxed` (a code well that must read as one) draws a frame.
  const box = boxed === true
  return (
    <div
      className={`text-sm ${box ? `rounded-sm border px-3 py-2 ${BLOCK_TONE[tone]}` : IN_CARD_RULE[tone]} ${className}`}
      data-contained={box ? 'box' : 'flat'}
    >
      {label && (
        <p className="mb-1 text-xs font-semibold text-fg-secondary">
          {label}
        </p>
      )}
      {icon ? (
        <div className="flex gap-2 items-start">
          {icon}
          <div className="min-w-0 flex-1">{children}</div>
        </div>
      ) : (
        children
      )}
    </div>
  )
}

// ─── SignalChip ───────────────────────────────────────────────
// Compact badge for status signals (Accepted, Spam, etc.).

type ChipTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'brand'

interface SignalChipProps {
  children: ReactNode
  tone?: ChipTone
  className?: string
  /** Native hover hint. Chips are terse by design; this carries the "why". */
  title?: string
}

/** A short signal label in the Badge's shapes (ADR 0077), truncating its words.
 *  Composes the recipes rather than importing Badge: ui/layout imports this file. */
export function SignalChip({ children, tone = 'neutral', className = '', title }: SignalChipProps) {
  const dot = isDotTone(tone)
  return (
    <span title={title} data-badge={dot ? 'dot' : 'tag'} className={`${dot ? BADGE_DOT_LABEL : BADGE_TAG} min-w-0 whitespace-nowrap ${className}`}>
      {dot ? <span aria-hidden="true" className={`${BADGE_DOT} ${DOT_TONE[tone]}`} /> : null}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  )
}

// ─── InlineProof ─────────────────────────────────────────────
// Key label in a key-value row (e.g. "Tester  @handle").

interface InlineProofProps {
  children: ReactNode
  className?: string
}

export function InlineProof({ children, className = '' }: InlineProofProps) {
  return (
    <span
      className={`inline-block max-w-full rounded ${CHIP_TONE.neutral} px-1.5 py-0.5 text-2xs font-medium shrink-0 ${className}`}
    >
      {children}
    </span>
  )
}

// ─── ActionPill ───────────────────────────────────────────────
// CTA chip that renders as a button, internal link, or external anchor.
// Accepts `to` for React Router navigation, `href` for external URLs,
// or `onClick` for callbacks. Matches the visual language of SignalChip
// but is interactive and supports a `brand` accent tone.

type PillTone = 'neutral' | 'brand' | 'ok' | 'danger' | 'warn'

// An action pill is outlined on the panel colour; its tone is the edge and the
// ink, never a wash behind the words (ADR 0077). The tint shows on hover only.
const PILL_TONE: Record<PillTone, string> = {
  neutral: 'border-edge-subtle bg-surface-raised text-fg-secondary hover:bg-surface-overlay hover:text-fg',
  brand:   'border-edge bg-surface-raised text-fg hover:bg-surface-overlay',
  ok:      'border-ok-edge bg-surface-raised text-ok-foreground hover:bg-ok-muted',
  danger:  'border-danger-edge bg-surface-raised text-danger-foreground hover:bg-danger-muted',
  warn:    'border-warn-edge bg-surface-raised text-warn-foreground hover:bg-warn-muted',
}

export interface ActionPillProps {
  children: ReactNode
  tone?: PillTone
  className?: string
  onClick?: () => void
  to?: string
  href?: string
}

export function ActionPill({ children, tone = 'neutral', className = '', onClick, to, href }: ActionPillProps) {
  const base = `inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-2xs font-medium transition-opacity cursor-pointer ${PILL_TONE[tone]} ${className}`
  if (to) {
    return <Link to={to} className={base}>{children}</Link>
  }
  if (href) {
    return <a href={href} target="_blank" rel="noopener noreferrer" className={base}>{children}</a>
  }
  return (
    <button type="button" onClick={onClick} className={base}>
      {children}
    </button>
  )
}

// ─── ActionPillRow ────────────────────────────────────────────
// Flex row wrapper for one or more ActionPills.

interface ActionPillRowProps {
  children: ReactNode
  className?: string
  /** Spotlight/coachmark anchor — must be forwarded to the DOM to be targetable. */
  'data-dav-anchor'?: string
}

export function ActionPillRow({ children, className = '', ...rest }: ActionPillRowProps) {
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`} {...rest}>
      {children}
    </div>
  )
}

// ─── MetaChip ─────────────────────────────────────────────────
// Labelled key-value: "Page: Reports queue" on one line, no box of its own
// (fresh-eyes sweep 2026-11-18: four bordered tiles in the report header were
// cards in a card, and the inbox "Page / Reports queue" chip wrapped to two
// lines). Used in report headers and inbox cards.
// The value row is a flex row: chips that pass several spans (reporter name +
// short id + "· view all") would otherwise render glued together, since JSX
// drops the newline between sibling elements.

export interface MetaChipProps {
  children: ReactNode
  label: string
  title?: string
  to?: string
  className?: string
}

export function MetaChip({ children, label, title, to, className = '' }: MetaChipProps) {
  const inner = (
    <>
      <span className="shrink-0 whitespace-nowrap text-2xs font-semibold text-fg-secondary">{label}:</span>
      <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-fg-muted">{children}</span>
    </>
  )
  const base = `inline-flex min-w-0 max-w-full items-baseline gap-1 text-xs ${className}`
  if (to) {
    return <Link to={to} title={title} className={`${base} hover:underline`}>{inner}</Link>
  }
  return <div title={title} className={base}>{inner}</div>
}

// ─── ConfidenceMeter ──────────────────────────────────────────
// Compact bar visualising a 0–1 confidence score.
// Used in report preview drawers alongside classification signals.

export interface ConfidenceMeterProps {
  confidence?: number | null
  className?: string
}

export function ConfidenceMeter({ confidence, className = '' }: ConfidenceMeterProps) {
  const pct = confidencePercent(confidence)
  if (pct == null || confidence == null) {
    return <span className={`text-2xs text-fg-faint ${className}`}>—</span>
  }

  const barTone = confidenceBarTone(confidence)
  const textTone = confidenceTextTone(pct)

  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      <div className="flex h-1.5 w-16 gap-px overflow-hidden rounded-full bg-surface-raised p-px">
        {Array.from({ length: CONFIDENCE_SEGMENT_COUNT }, (_, i) => (
          <span
            key={i}
            className={`flex-1 rounded-hairline motion-safe:transition-opacity ${
              confidenceSegmentFilled(pct, i) ? barTone : 'bg-edge-subtle/80'
            }`}
          />
        ))}
      </div>
      <span className={`text-2xs tabular-nums font-mono font-medium ${textTone}`}>{pct}%</span>
    </div>
  )
}

