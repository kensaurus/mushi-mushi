/**
 * Shell chrome primitives — header context switchers (team / project).
 */

import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Link, type LinkProps } from 'react-router-dom'
import type { BadgeTone } from './layout'

// max-sm: a 40 px tap floor on phones (the team chip measured 27 px at 390 CSS px,
// live walk 2026-12-01); desktop keeps the compact chip. The touch bump is sm-and-up
// only, so it never competes with the phone floor on the same property.
const TRIGGER_BASE =
  // A text trigger with a chevron, no pill border (owner 2026-12-06: no boxes in the header's top row).
  'inline-flex min-h-6 sm:pointer-coarse:min-h-8 max-sm:min-h-10 max-sm:min-w-10 max-w-full items-center gap-1 rounded-sm px-1.5 py-1 text-2xs text-fg-secondary hover:bg-surface-overlay hover:text-fg aria-expanded:bg-surface-overlay aria-expanded:text-fg motion-safe:transition-opacity min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 xl:gap-1.5 xl:px-2'

/**
 * A header chip's accessible name: the words shown on it first, in order, then what it does
 * ("Personal workspace, Free — switch team"). WCAG 2.5.3: a voice-control user says what they see.
 * A name that led with "Team:" and left out the plan failed axe on every console page (2026-12-10).
 */
export function headerChipName(shown: ReadonlyArray<string | null | undefined>, action: string): string {
  const words = shown.map((s) => s?.trim()).filter(Boolean).join(', ')
  return words ? `${words} — ${action}` : action
}

export interface HeaderContextChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Uppercase kicker label, e.g. "Team" or "Project". */
  kicker?: string
  /**
   * Leading glyph that replaces the uppercase kicker text. The kicker word
   * still reaches assistive tech through `title`/`aria-label`, but the header
   * stops spending ~55px per switcher on the words TEAM and PROJECT — which
   * is what squeezed long project names into "the-wanting-mi…".
   */
  icon?: ReactNode
  /** Primary label (truncated). */
  label: ReactNode
  /** Secondary words after the label (plan, state). `badgeTone` is kept as a data hook. */
  badge?: ReactNode
  badgeTone?: BadgeTone
  /** Trailing affordance (chevron, skeleton, etc.). */
  trailing?: ReactNode
  /** Hide kicker below `sm` (legacy project switcher). */
  kickerHiddenSm?: boolean
  /** Hide kicker below `lg` — saves header width on laptop viewports. */
  kickerHiddenBelowLg?: boolean
  /** Hide plan/status badge below `xl` — full label stays in `title`. */
  badgeHiddenBelowXl?: boolean
  /** Accent CTA styling for empty-state create actions. */
  variant?: 'default' | 'accent'
}

export function HeaderContextChip({
  kicker,
  icon,
  label,
  badge,
  badgeTone,
  trailing,
  kickerHiddenSm,
  kickerHiddenBelowLg,
  badgeHiddenBelowXl,
  variant = 'default',
  className = '',
  type = 'button',
  title,
  ...props
}: HeaderContextChipProps) {
  const kickerClass = kickerHiddenBelowLg
    ? ' hidden lg:inline'
    : kickerHiddenSm
      ? ' hidden sm:inline'
      : ''
  // An icon replaces the kicker word entirely; the word survives in the
  // tooltip so nothing is lost for a first-time or assistive-tech user.
  const resolvedTitle =
    title ?? (kicker && typeof label === 'string' ? `${kicker}: ${label}` : undefined)
  const variantClass =
    variant === 'accent'
      ? 'text-brand hover:bg-brand-subtle'
      : ''
  return (
    <button
      type={type}
      title={resolvedTitle}
      className={`${TRIGGER_BASE} ${variantClass} ${className}`.trim()}
      {...props}
    >
      {icon ? (
        <span className="shrink-0 inline-flex items-center text-fg-muted [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden>
          {icon}
        </span>
      ) : kicker ? (
        <span
          className={`text-2xs text-fg-secondary shrink-0${kickerClass} font-semibold`}
        >
          {kicker}
        </span>
      ) : null}{' '}
      {/* Wider than before: dropping the kicker word buys ~55px, which goes to
          the name so real project slugs stop truncating mid-word. */}
      {/* {' '} between the parts: axe joins side-by-side spans with no space ("kenjiStudio · no
          charge"), which the name "kenji, Studio · no charge — switch team" does not hold (live
          check of 0.1.835). Flex ignores a text node that is only space. */}
      <span className="max-w-[7rem] sm:max-w-[9rem] lg:max-w-[12rem] xl:max-w-[15rem] min-w-0 truncate font-medium inline-flex items-center gap-1">{label}</span>{' '}
      {badge != null && badge !== false ? (
        typeof badge === 'string' || typeof badge === 'number' ? (
          <span
            // One display utility only: with both `inline-flex` and `hidden`
            // on the element, inline-flex won and the badge never hid below
            // xl (it took header width at 390px).
            // Secondary words after a hairline, not a tag inside the chip's own
            // border: a box in a box read as a highlighter (ADR 0077). Sentence
            // case: the uppercase "STUDIO · FREE" shouted.
            // Whole words, never cut: the badge is a short fixed set (a plan name, "· no charge",
            // "Self-hosted", "Guest"), and a 6.5rem cap read "Studio · no charg" at 1440 (walk
            // r9 NEW 7). The team name beside it is the part that truncates.
            data-tone={badgeTone ?? 'neutral'}
            data-chip-badge
            className={`${badgeHiddenBelowXl ? 'hidden xl:inline-flex' : 'inline-flex'} h-4 items-center whitespace-nowrap border-l border-edge-subtle pl-1.5 text-2xs font-medium text-fg-muted shrink-0`}
          >
            {badge}
          </span>
        ) : (
          badge
        )
      ) : null}
      {trailing}
    </button>
  )
}

/** Non-interactive skeleton matching HeaderContextChip footprint. */
export function HeaderContextChipSkeleton({ label, className = '' }: { label: string; className?: string }) {
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={`${TRIGGER_BASE} text-fg-faint motion-safe:animate-pulse ${className}`.trim()}
    >
      {label}
    </div>
  )
}

/** Router link matching HeaderContextChip footprint. */
export function HeaderContextChipLink({
  children,
  className = '',
  ...props
}: LinkProps) {
  return (
    <Link className={`${TRIGGER_BASE} ${className}`.trim()} {...props}>
      {children}
    </Link>
  )
}
