import React, { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ConfigHelp } from '../ConfigHelp';
import { isDevFacingHint } from '../../lib/devHintCopy';
import {
  BADGE_DOT,
  BADGE_DOT_LABEL,
  BADGE_SCORE,
  BADGE_TAG,
  COUNT_TONE,
  DOT_SHAPE, DOT_TONE,
  GLYPH_TONE,
  badgeVariantTone,
  isDotTone,
  stripRecipeColours,
  toneFromClassName,
  type BadgeVariant,
  type ChipToneKey,
} from '../../lib/chipTone';
import { PanelErrorBoundary } from '../PanelErrorBoundary';
import { ContainedBlock } from '../report-detail/ReportSurface';
import { InsideCardContext, useInsideCard } from '../../lib/insideCard';
import { flattenLayoutClasses } from '../../lib/flatLayout';
import { InfoHint } from './fields';
import { panelIcon } from './titleIcons';
import { RelativeTime, formatRelative } from './metrics';
import { noteUserInput, useIdleState } from '../../lib/userIdle';
import { consoleClock, consoleDate } from '../../lib/format';
import { severityLook } from '../../lib/severityTraffic'
import { SeverityMark } from '../signal/SeverityMark'


/* ── LabelHelp ──────────────────────────────────────────────────────────────
 *
 * Tiny shared helper used by every form primitive below. Picks the right help
 * affordance for a label given the two opt-in props every primitive now
 * accepts:
 *
 *   - `helpId`  → rich click-to-open <ConfigHelp> popover (5-section card,
 *                 dictionary-backed, also feeds docs/CONFIG_REFERENCE.md).
 *   - `tooltip` → legacy short-string hover tooltip via <InfoHint>. Kept for
 *                 backwards compatibility with the dozens of existing call
 *                 sites that pass a one-line hint inline.
 *
 * `helpId` wins when both are set — the dictionary entry's `summary` already
 * powers the trigger's hover preview, so showing both would duplicate the
 * one-liner. */
export function LabelHelp({ helpId, tooltip }: { helpId?: string; tooltip?: string }) {
  if (helpId) return <ConfigHelp helpId={helpId} />
  if (tooltip) return <InfoHint content={tooltip} />
  return null
}

/* ── Badge ──────────────────────────────────────────────────────────────── */

export type BadgeTone = ChipToneKey

interface BadgeProps
  extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children' | 'className' | 'title' | 'aria-label'> {
  children: ReactNode
  className?: string
  title?: string
  'data-testid'?: string
  /**
   * Accessible name for chips whose visible text is an abbreviation or glyph
   * ("↑ v1.33.1"). Callers passed this before it was declared, and it was
   * dropped on the floor — the chip had no accessible name at all.
   */
  'aria-label'?: string
  /**
   * One of the six variants (ADR 0077): `neutral` (an outlined tag), `info`,
   * `success`, `warning`, `danger` (a dot + the word) or `score` (a numeric
   * pill whose dot takes `tone`).
   */
  variant?: BadgeVariant
  /** A tone from lib/chipTone.ts. `neutral` / `brand` draw the outlined tag,
   *  every other tone a dot + word. With `variant="score"` it colours the dot. */
  tone?: BadgeTone
  /** Leading glyph or icon in the tone's colour; replaces the dot. */
  icon?: ReactNode
  /** Draw a neutral or brand tone as a grey dot + word instead of a tag, so a
   *  state list ("Serious" / "Other") keeps one shape. */
  dot?: boolean
}

/**
 * The console's one label: plan tag, Beta, branch, platform, a state, a score.
 *
 * - `neutral` (default): an outlined tag on the panel colour, never a tint.
 * - `info` / `success` / `warning` / `danger` (or a status `tone`): a coloured
 *   dot and the word, with no box. The word carries the meaning (WCAG 1.4.1).
 * - `score`: a clean numeric pill, opaque so it reads over a picture.
 *
 * 2026-12-01 (owner: "weird text floating in background color"): a tinted box
 * hugging the word read as a highlighter mark (ADR 0077). A run state uses
 * `StatusPill`, a bug severity `SeverityPill`, a number `CountBadge`.
 */
export function Badge({ children, className = '', title, variant, tone, icon, dot = false, 'aria-label': ariaLabel, ...rest }: BadgeProps) {
  // A page that still passes its own recipe map through className (`className={STATUS_TONE[s]}`)
  // gets the label shape in that tone; the recipe's fill, ink and edge are dropped (ADR 0077).
  const legacy = toneFromClassName(className)
  const cls = legacy ? stripRecipeColours(className) : className
  const resolved: BadgeTone =
    tone ?? legacy ?? (variant && variant !== 'score' ? badgeVariantTone(variant) : 'neutral')
  const shape = variant === 'score' ? 'score' : dot || isDotTone(resolved) ? 'dot' : 'tag'
  const base = shape === 'score' ? BADGE_SCORE : shape === 'dot' ? BADGE_DOT_LABEL : BADGE_TAG
  const mark = icon ? (
    // A text glyph keeps its space ("✕ Not posted" stays one phrase in textContent); flex drops it visually.
    <span aria-hidden="true" className={`shrink-0 leading-none ${shape === 'tag' ? 'text-fg-muted' : GLYPH_TONE[resolved]}`}>
      {icon}
      {typeof icon === 'string' ? ' ' : null}
    </span>
  ) : shape === 'tag' || (shape === 'score' && !isDotTone(resolved)) ? null : (
    <span aria-hidden="true" data-testid="badge-dot" className={`${BADGE_DOT} ${DOT_TONE[resolved]} ${DOT_SHAPE[resolved] ?? ''}`} />
  )
  return (
    <span
      {...rest}
      title={title}
      aria-label={ariaLabel}
      data-badge={shape}
      data-tone={resolved}
      className={`${base} ${cls}`.trim()}
    >
      {mark}
      {children}
    </span>
  )
}

/** A score out of `max` as the numeric pill, its band (≤ 4 poor, ≤ 6 fair, else good) as the dot. */
export function ScoreBadge({
  score,
  max = 10,
  showMax = true,
  className = '',
}: {
  score: number
  max?: number
  /** False in a column already headed "Score": the pill shows "4", not "4/10". */
  showMax?: boolean
  className?: string
}) {
  const band = Math.round(score) / max
  const tone: BadgeTone = band <= 0.4 ? 'danger' : band <= 0.6 ? 'warn' : 'ok'
  return (
    <Badge variant="score" tone={tone} className={className} role="img" aria-label={`Score ${score} out of ${max}`}>
      {showMax ? `${score}/${max}` : score}
    </Badge>
  )
}

/** A number: sidebar counts, tab counts, "+3". Capped at 99+.
 *  Neutral is plain digits (inventory); a status tone is a solid pill ("needs you").
 *  @internal the part the lint rule names (ADR 0077); no page shows one since the menu lost its numbers (ADR 0176) */
export function CountBadge({
  count,
  tone = 'neutral',
  label,
  className = '',
}: {
  count: number
  tone?: BadgeTone
  /** Accessible name ("3 failed fixes"); the number alone is ambiguous. */
  label?: string
  className?: string
}) {
  return (
    // mushi-mushi-allowlist: the count primitive itself (COUNT_TONE is a solid pill or plain digits, never a tint)
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      title={label}
      data-tone={tone}
      className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-2xs leading-none font-semibold tabular-nums ${COUNT_TONE[tone]} ${className}`.trim()}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

/** A bug severity: its shape in the severity's colour and the word (never colour
 *  alone, WCAG 1.4.1), with no box (ADR 0077). */
export function SeverityPill({
  severity,
  short = false,
  className = '',
}: {
  severity: string | null | undefined
  /** "Crit" / "High" / "Med" / "Low" for dense table cells. */
  short?: boolean
  className?: string
}) {
  const s = severityLook(severity)
  return (
    <span
      title={`Severity: ${s.label}`}
      // The glyph is decorative and "Med" is short: the accessible name is the full word.
      role="img"
      aria-label={`Severity ${s.label}`}
      data-severity={severity ?? 'unscored'}
      data-testid="severity-pill"
      className={`${BADGE_DOT_LABEL} shrink-0 whitespace-nowrap ${className}`.trim()}
    >
      <SeverityMark severity={severity} />
      <span data-word="">{short ? s.short : s.label}</span>
    </span>
  )
}

/** error / warn / info finding severity as a labelled chip (text, not colour
 *  alone). One home for the recipe, design-deviance, code-health and
 *  full-stack audit lists; anything else renders Info. */
export function FindingSeverityBadge({ severity }: { severity: unknown }) {
  if (severity === 'error') return <Badge tone="danger">Error</Badge>
  if (severity === 'warn') return <Badge tone="warn">Warning</Badge>
  return <Badge tone="neutral">Info</Badge>
}

/* ── Card ─────────────────────────────────────────────────────────────────
 *
 * Guide surface elevation: page bg → FeatureExplainPanel (raised) → stage rows
 * (overlay or semantic muted). Inside Card use variant="inset" (page surface).
 * Never use bg-transparent or alpha-mixed surface tokens — they bleed page gray. */

interface CardProps {
  children: ReactNode
  className?: string
  interactive?: boolean
  /** @deprecated Prefer `variant="elevated"`. */
  elevated?: boolean
  /** `flat` = diet panel (border-only). `elevated` = gradient KPI tiles. Default keeps legacy raised surface. */
  variant?: 'default' | 'flat' | 'elevated'
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void
  title?: string
  /** Inline style forwarded to the card root. Needed so callers (e.g.
   *  staggered KPI tiles) can pass an `animationDelay` to the actual grid
   *  item rather than a nested wrapper that the keyframe never reaches. */
  style?: React.CSSProperties
  /** Forwarded to the card root for tests and e2e selectors. */
  'data-testid'?: string
  /** Anchor id on the card root, so a link can jump to it (`#id`). */
  id?: string
}

export function Card({
  children,
  className = '',
  interactive,
  elevated: _elevated,
  variant: _variant,
  onClick,
  title,
  style,
  'data-testid': testId,
  id,
}: CardProps) {
  // ADR 0099: a card is a ruled section, not a box. Top level: a hairline over
  // its heading, no fill, no side borders, no radius, no shadow. Inside another
  // card: no rule of its own either, so a container never sits in a container.
  // `variant` and `elevated` stay accepted for old call sites; every variant is flat.
  const nested = useInsideCard()
  // When the card has an onClick handler we promote it to button semantics so
  // the keyboard story is honest — a div with a click handler isn't reachable.
  const interactiveProps = onClick
    ? {
        role: 'button' as const,
        tabIndex: 0,
        onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onClick(e as unknown as React.MouseEvent<HTMLDivElement>)
          }
        },
      }
    : {}
  const interactiveCls =
    interactive || onClick
      ? 'cursor-pointer hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60'
      : ''
  return (
    <div
      className={`${nested ? 'layout-nested' : 'layout-section'} ${interactiveCls} ${flattenLayoutClasses(className)}`}
      style={style}
      onClick={onClick}
      title={title}
      data-testid={testId}
      data-layout={nested ? 'nested' : 'section'}
      id={id}
      {...interactiveProps}
    >
      {/* A part that breaks says so in its own place (Section keeps its heading too); its neighbours stay. */}
      <InsideCardContext.Provider value>{nested ? children : <PanelErrorBoundary label={title ?? id} headed>{children}</PanelErrorBoundary>}</InsideCardContext.Provider>
    </div>
  )
}

/* ── PanelHeader — canonical card section title + separator ───────────────
 *
 * Every dashboard tile, chart card, and table panel uses this for the
 * title→content boundary. Do not roll ad-hoc uppercase labels — import
 * PanelHeader inside a Card, or use Section (Card + header bundled).
 *
 * NN/g #4 Consistency: one separator rhythm across the admin console.
 */

// ADR 0099: the section's own top rule separates it; the title needs no second line.
const PANEL_HEADER_SEPARATOR = ''

interface PanelHeaderProps {
  title: ReactNode
  /** One sentence behind an (i) right after the title. */
  hint?: string
  action?: ReactNode
  icon?: ReactNode
  className?: string
  /** Dashboard tiles default to uppercase; detail sections pass false. */
  uppercase?: boolean
  as?: 'h2' | 'h3' | 'p' | 'div'
  /** `card` for a tile inside a section; `section` for a page section, in the heading face. */
  level?: 'card' | 'section'
}

function PanelHeader({
  title,
  hint,
  action,
  icon,
  className = '',
  uppercase = true,
  as: TitleTag = 'h3',
  level = 'card',
}: PanelHeaderProps) {
  // A section's name is in the heading face (ADR 0171, styles/page-look.css); a tile's title inside a
  // section is a small label in the secondary ink. The levels differ by face and size, not by a box.
  const titleCls = level === 'section'
    ? 'section-title'
    : uppercase ? 'text-xs font-medium text-fg-secondary' : 'text-sm font-semibold text-fg'
  return (
    <div className={`mb-2 ${PANEL_HEADER_SEPARATOR} ${className}`}>
      {/* flex-wrap + max-w-full: a wide action (a segmented control plus a
          search field on Spam & abuse) drops under the title on a phone
          instead of scrolling <main> sideways. */}
      {/* Two sections side by side: their titles stand level whatever is at the end of the line. A button
          grows up into the space above the title, never pushes the title down. */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:items-start">
        <TitleTag className={`flex min-w-0 items-center gap-1.5 ${titleCls}`}>
          {icon && (
            <span className="shrink-0 text-fg-muted [&>svg]:h-4 [&>svg]:w-4">{icon}</span>
          )}
          <span className="truncate phone:whitespace-normal">{title}</span>
          {hint ? <InfoHint content={hint} /> : null}
        </TitleTag>
        {/* Header links ("All reports →") were 16px-tall text; give a bare
            link child a 24px target without restyling every caller. */}
        {action != null && (
          <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2 sm:-mt-1.5 sm:min-h-8 [&>a]:inline-flex [&>a]:min-h-6 [&>a]:items-center max-sm:[&>a]:min-h-10">
            {action}
          </div>
        )}
      </div>
    </div>
  )
}

/** Opaque bordered panel — use instead of ad-hoc bg-surface-raised divs. */
export function SurfacePanel({
  children,
  className = '',
  ...props
}: {
  children: ReactNode
  className?: string
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`card-flat ${className}`} {...props}>
      {children}
    </div>
  )
}

/** Grouped list container — Supabase Settings / Add-ons pattern. */
export function Panel({
  children,
  className = '',
  ...props
}: {
  children: ReactNode
  className?: string
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`panel ${className}`} {...props}>
      {children}
    </div>
  )
}

export function PanelSectionLabel({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  const icon = typeof children === 'string' ? panelIcon(children) : null
  return (
    <p className={`section-title mb-2 ${icon ? 'flex items-center gap-1.5 ' : ''}${className}`}>
      {icon}
      {children}
    </p>
  )
}

/* ── Section (labeled card for detail views) ────────────────────────────── */

/**
 * Freshness metadata accepted by `<Section>` and rendered through
 * `<FreshnessPill>`. Pages typically forward `usePageData`'s
 * `lastFetchedAt`, `isValidating`, and `useRealtimeReload`'s `channelState`.
 *
 * Wave T.1 (2026-04-23): Sections that show live data win a tiny "Updated
 * 4 s ago" pill in the top-right that pulses while a background refetch is
 * in flight and turns red when realtime drops — gives users a constant
 * trust signal that the page isn't lying about its data.
 */
export interface SectionFreshness {
  /** ISO timestamp of the last successful data fetch, or null until first
   *  load resolves. */
  at: string | null
  /** True while a background refetch is in flight (post-first-load). */
  isValidating?: boolean
  /** Realtime channel state — `dropped` adds a red ring + screen-reader
   *  warning so users know stale data is possible. */
  channel?: 'idle' | 'live' | 'dropped'
  /**
   * What the time is, when it is not when this page read the data: "Last graded" for numbers a job
   * worked out (review 2026-12-14 M2: "Updated just now" stood beside grades a week old).
   * Default "Updated".
   */
  verb?: string
}

interface SectionProps {
  title: string
  /** One sentence behind an (i) right after the title, never in the far corner. */
  hint?: string
  children: ReactNode
  className?: string
  action?: ReactNode
  /** Default: the title's icon in titleIcons; `null` for none. */
  icon?: ReactNode
  /** Optional freshness pill rendered top-right. Pages opt in by passing
   *  `lastFetchedAt`/`isValidating` from `usePageData` plus the realtime
   *  channel state. */
  freshness?: SectionFreshness
  /** Anchor id so other surfaces can link to this section (`#id`). */
  id?: string
}

export function Section({ title, hint, children, className = '', action, icon, freshness, id }: SectionProps) {
  return (
    <Card id={id} className={`scroll-mt-6 ${className}`}>
      <PanelHeader
        title={title}
        hint={hint}
        icon={icon === undefined ? panelIcon(title) : icon}
        uppercase={false}
        level="section"
        action={
          <>
            {freshness && <FreshnessPill {...freshness} />}
            {action}
          </>
        }
      />
      <PanelErrorBoundary label={title} headed>{children}</PanelErrorBoundary>
    </Card>
  )
}

/** Neutral chrome surface for informational help strips (de-amber rule). */
const HELP_BANNER_TONE: Record<'neutral' | 'warn' | 'danger' | 'info', string> = {
  neutral: 'border-chrome-border bg-chrome text-fg-secondary',
  warn: 'border-warn-edge bg-warn-muted text-fg', // mushi-mushi-allowlist: HelpBanner adds `border`
  danger: 'border-danger-edge bg-danger-muted text-fg', // mushi-mushi-allowlist: HelpBanner adds `border`
  info: 'border-info-edge bg-info-muted text-fg', // mushi-mushi-allowlist: HelpBanner adds `border`
}

export interface HelpBannerProps {
  children: ReactNode
  className?: string
  /** Default `neutral` — use semantic tones only for real status, not page help. */
  tone?: keyof typeof HELP_BANNER_TONE
  title?: string
  icon?: ReactNode
  role?: 'status' | 'note' | 'alert'
  'data-testid'?: string
}

/** Compact inline help / guidance strip — prefer over raw `bg-warn/10` for info copy. */
export function HelpBanner({
  children,
  className = '',
  tone = 'neutral',
  title,
  icon,
  role,
  'data-testid': testId,
}: HelpBannerProps) {
  return (
    <div
      role={role}
      data-testid={testId}
      className={`flex items-start gap-3 rounded-sm border px-3 py-2 ${HELP_BANNER_TONE[tone]} ${className}`}
    >
      {icon ? <span className="mt-0.5 shrink-0" aria-hidden>{icon}</span> : null}
      <div className="min-w-0 flex-1">
        {title ? <p className="text-sm font-semibold text-fg">{title}</p> : null}
        <div className={title ? 'mt-1 max-w-reading text-sm text-fg-secondary leading-relaxed' : 'max-w-reading text-sm leading-relaxed'}>
          {children}
        </div>
      </div>
    </div>
  )
}

/** @deprecated Prefer PagePosture guide slot (POSTURE_PRIORITY.guide). Renders nothing — hints belong in posture, not under snapshots (Wave 5). */
export function SnapshotSectionHint({
  text: _text,
  className: _className = 'mb-3',
}: {
  text?: string | null
  className?: string
}) {
  return null
}

/** Same filter for one-line scope hints under page headers. */
export function PageScopeHint({
  text,
  className = 'mb-1',
}: {
  text?: string | null
  className?: string
}) {
  if (isDevFacingHint(text) || !text) return null
  return (
    <ContainedBlock tone="muted" className={className}>
      <p className="text-xs leading-relaxed text-fg-muted">{text}</p>
    </ContainedBlock>
  )
}

/* ── FreshnessPill — "Updated 4 s ago" trust signal ─────────────────────── */

interface FreshnessPillProps extends SectionFreshness {
  className?: string
  /** The page itself says that live updates stopped, so "…" on a phone has nothing to add. */
  saidOnPage?: boolean
}

/**
 * Top-right chip that gives every section an "I'm not lying" receipt:
 *
 *   - Renders `Updated <relative-time>` so users always know the age of
 *     the data on screen. No timestamp = neutral "Loading…".
 *   - `motion-safe:animate-pulse` on the dot while `isValidating` so a
 *     background refetch is visible without flashing the panel.
 *   - When the realtime channel has dropped it says so as a note, "Updates paused, last 12:04":
 *     the numbers on screen are the ones just read. Red only once they are old (STALE_MS).
 *
 * Cheap to render; safe to mount on every Section. Use directly via the
 * `<Section freshness={...}>` prop, or render inline next to bespoke
 * headers (e.g. KpiRow on Dashboard which is a grid, not a Section).
 */
/* ── StatGrid — responsive metric tile row ────────────────────────────────
 *
 * The page's numbers in one panel, a hairline between them, not a box each (ADR 0147, one level of
 * panel). Auto-fit, so the cells share the width whatever their number. Each cell draws its left and
 * top line and is pulled 1 px over the panel's edge, so no line shows at the start of a row.
 */

interface StatGridProps {
  children: ReactNode
  className?: string
  /** Minimum track width before wrapping (default 10.5rem). */
  minCol?: string
}

export function StatGrid({ children, className = '', minCol = '10.5rem' }: StatGridProps) {
  return (
    <Card className={`overflow-hidden p-0 ${className}`}>
      <div
        className="panel-bleed grid min-w-0 [&>*]:-ml-px [&>*]:-mt-px [&>*]:min-w-0 [&>*]:border-l [&>*]:border-t [&>*]:border-rule-subtle"
        style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minCol}), 1fr))` }}
      >
        {children}
      </div>
    </Card>
  )
}

/* ── WorkbenchSplit — sidebar + primary pane ──────────────────────────────
 *
 * Atlas/chat workbench: stacks on compact widths, side-by-side from xl up,
 * and reserves viewport height so the primary pane can scroll internally.
 */

const WORKBENCH_SIDEBAR_WIDTH = {
  sm: 'minmax(11rem, 13rem)',
  md: 'minmax(13rem, 16rem)',
  lg: 'minmax(14rem, 20rem)',
} as const

interface WorkbenchSplitProps {
  sidebar: ReactNode
  /** What the side column holds, for screen readers: the console's own sidebar is a landmark too. */
  sidebarLabel: string
  children: ReactNode
  className?: string
  sidebarWidth?: keyof typeof WORKBENCH_SIDEBAR_WIDTH
  /** Minimum workbench height on xl+ (defaults to viewport-aware clamp). */
  minHeightClass?: string
}

export function WorkbenchSplit({
  sidebar,
  sidebarLabel,
  children,
  className = '',
  sidebarWidth = 'md',
  minHeightClass = 'xl:min-h-[min(72dvh,calc(100dvh-13rem))]',
}: WorkbenchSplitProps) {
  const sidebarTrack = WORKBENCH_SIDEBAR_WIDTH[sidebarWidth]
  return (
    <div
      className={`grid min-h-0 min-w-0 grid-cols-1 gap-3 xl:grid-cols-[var(--workbench-sidebar)_minmax(0,1fr)] xl:items-stretch ${minHeightClass} ${className}`}
      style={{ ['--workbench-sidebar' as string]: sidebarTrack }}
    >
      <aside aria-label={sidebarLabel} className="min-w-0 shrink-0 xl:flex xl:max-h-full xl:flex-col">{sidebar}</aside>
      <div className="flex min-h-0 min-w-0 flex-col">{children}</div>
    </div>
  )
}

/** @internal Exported for tests. Pure: the data is under a minute old (seconds are noise in a status line). */
function freshWithinMinute(at: string | Date, now: number = Date.now()): boolean {
  const t = typeof at === 'string' ? Date.parse(at) : at.getTime()
  return Number.isFinite(t) && now - t < 60_000
}

/** Without live updates, what was read this long ago can no longer be taken for what is. */
const STALE_MS = 10 * 60_000

/** @internal The words both places use (here, and beside the severities on a narrow Bugs page). */
export function pausedWords(at: string | Date | null | undefined): string {
  return at ? `Updates paused, last ${consoleClock(at)}` : 'Updates paused'
}

/** True once data without live updates is old. Counts by itself: nothing else redraws the line then. */
function useStale(at: string | Date | null | undefined, dropped: boolean): boolean {
  const read = at ? new Date(at).getTime() : null
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!dropped || read == null) return
    const wait = read + STALE_MS - Date.now()
    if (wait <= 0) return
    const t = setTimeout(() => redraw((n) => n + 1), wait + 50)
    return () => clearTimeout(t)
  }, [dropped, read])
  return dropped && (read == null || Date.now() - read >= STALE_MS)
}

export function FreshnessPill({ at, isValidating, channel, verb = 'Updated', className = '', saidOnPage = false }: FreshnessPillProps) {
  // Nobody has used the console for 15 minutes: live updates are paused (lib/userIdle.ts). Say so,
  // quietly, with one way back; any click or key also resumes and refreshes.
  const idle = useIdleState()
  const dropped = channel === 'dropped'
  const stale = useStale(at, dropped)
  if (idle === 'paused') {
    return (
      <span
        role="status"
        aria-live="polite"
        className={`inline-flex items-center gap-1.5 whitespace-nowrap py-px text-3xs leading-tight text-fg-muted ${className}`}
        data-testid="freshness-paused"
      >
        <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-fg-faint" />
        Paused while idle ·{' '}
        <button type="button" onClick={noteUserInput} className="font-medium text-fg-secondary underline-offset-2 hover:text-fg hover:underline">
          Resume
        </button>
      </span>
    )
  }
  // Nothing until there is a time to say (owner 2026-12-06): with no data it drew a lone dot and
  // "—" beside "How this page works", which read as a stray glyph.
  if (!at && !dropped) return null
  const dotClass = stale
    ? 'bg-danger'
    : dropped
    ? 'bg-fg-faint'
    : isValidating
    ? 'bg-info motion-safe:animate-pulse'
    : channel === 'live'
    ? 'bg-ok'
    : 'bg-fg-faint'
  // A status line, not a box (ADR 0077): the dot carries the state, the words say it.
  const wordClass = stale ? 'text-danger-foreground font-medium' : 'text-fg-muted'
  const label = dropped
    ? `${pausedWords(at)}. Changes do not show by themselves; load the page again to see them.`
    : isValidating
    ? 'Refreshing data…'
    : at
    ? freshWithinMinute(at)
      ? `${verb} just now`
      : `${verb} ${formatRelative(at)}`
    : 'Awaiting first data'
  return (
    <span
      role="status"
      aria-live="polite"
      aria-label={label}
      title={label}
      data-notice={stale && !saidOnPage ? 'live updates stopped' : undefined}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap py-px text-3xs leading-tight ${wordClass} ${className}`}
    >
      <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 rounded-full ${dotClass}`} />
      {/* The box is sized for a settled "x minutes ago" from the first paint:
          the pill sits in a wrapping header actions row, so growing from "—"
          to the timestamp used to re-wrap the row and drop the page by a
          line (layout shift). Left-aligned: right-aligned, a short "now" sat a
          gap away from its dot and read as a broken pill (owner, 2026-10-30). */}
      {/* 2026-11-18 (fresh-eyes): a grey filled box around a lone "now" read as a loading
          skeleton. No fill now, and the word "Updated" says what the time is. */}
      <span className="inline-block text-left tabular-nums" style={{ minWidth: '4.5rem' }}>
        {dropped ? (
          pausedWords(at)
        ) : at ? (
          // Under a minute it says "just now": each re-render moved "now" to "1 second ago", "3 seconds ago"…,
          // so the header kept changing while the page loaded (Screens check 2026-12-05: Home settled at 6.9 s).
          freshWithinMinute(at) ? (
            <span title={consoleDate(at, { time: true })}>{verb} just now</span>
          ) : (
            <>
              {verb} <RelativeTime value={at} className="cursor-default" />
            </>
          )
        ) : (
          'Awaiting first data'
        )}
      </span>
    </span>
  )
}
