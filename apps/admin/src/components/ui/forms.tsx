import React, { useState, useEffect, forwardRef } from 'react';
import type { ReactNode, SelectHTMLAttributes, ButtonHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { Link } from 'react-router-dom';
import { LabelHelp } from './layout';
import { CHIP_TONE, LINK_ACCENT } from '../../lib/chipTone'
import { ACTION_INTENT_VARIANT, type ActionIntent } from '../../lib/actionIntent'
import { BUTTON_KINDS, strengthOf, type ButtonGlyph, type ButtonKind, type ButtonStrength } from '../../lib/buttonKind'
import { ButtonGlyphIcon } from './button-glyph'
import { TAB_ACTIVE_CLASS, TAB_CLASS, TAB_IDLE_CLASS, TAB_STRIP_CLASS } from '../../lib/appChrome'
import { useEdgeFade } from '../../lib/useEdgeFade'
import { StripScrollFrame } from './strip-scroll'


/* ── FilterSelect ───────────────────────────────────────────────────────── */

interface FilterSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string
  options: readonly string[]
  /** Override auto-generated id; defaults to filter-{slugified-label}. */
  id?: string
  /** Human label for an option value; the raw value shows when omitted. */
  optionLabel?: (value: string) => string
}

/** Compact filter-bar select chrome — matches FilterSelect. */
export const FILTER_SELECT_CLASS =
  'bg-surface-raised border border-edge-subtle rounded-sm px-2 py-1 text-xs text-fg-secondary hover:border-edge focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/40 motion-safe:transition-opacity motion-safe:duration-150'

export function FilterSelect({ label, options, id, className = '', optionLabel, ...rest }: FilterSelectProps) {
  const selectId = id ?? `filter-${label.toLowerCase().replace(/\s+/g, '-')}`
  return (
    <label className="inline-flex flex-col gap-0.5">
      <span className="sr-only">{label}</span>
      <select
        id={selectId}
        aria-label={label}
        {...rest}
        className={`${FILTER_SELECT_CLASS} ${className}`}
      >
        <option value="">All {label}</option>
        {options.filter(Boolean).map((opt) => (
          <option key={opt} value={opt}>{optionLabel ? optionLabel(opt) : opt}</option>
        ))}
      </select>
    </label>
  )
}

/* ── SegmentedControl (brand-pill radio group) ─────────────────────────── */

/**
 * @internal Exported for tests. The track when a caller asks for neither `wrap` nor `scrollable`:
 * one row, and on a phone its segments wrap rather than run past the column. Before
 * (consistency pass 2026-12-06), five tabs on Compliance were cut off at 390 px ("Reside…")
 * with nothing to scroll them into view.
 */
export const SEGMENT_TRACK_DEFAULT = 'inline-flex max-sm:flex-wrap'

export interface SegmentedControlOption<T extends string> {
  id: T
  label: string
  count?: number | string
}

interface SegmentedControlProps<T extends string> {
  value: T
  options: readonly SegmentedControlOption<T>[]
  onChange: (next: T) => void
  /** Optional tiny prefix label rendered to the left of the track. */
  label?: string
  ariaLabel?: string
  size?: 'sm' | 'md'
  /** Allow segments to wrap on narrow viewports instead of overflowing. */
  wrap?: boolean
  /** Horizontal scroll strip for many tabs — keeps one row on narrow viewports. */
  scrollable?: boolean
  /** Segments cannot be chosen. Assistive tech and keyboard users hear the control as unavailable. */
  disabled?: boolean
  className?: string
  /**
   * `tabs`: a page's section tabs, drawn as underline tabs like TabbedSubNav (owner 2026-12-06:
   * the boxed track is for picking an option, not for moving between a page's sections). One
   * row that swipes on a phone; `wrap` and `scrollable` do not apply.
   */
  appearance?: 'segments' | 'tabs'
}

// Hit-area floor (WCAG 2.5.8): 24px on mouse layouts, 32px where the
// primary pointer is coarse. min-height keeps dense desktop chrome compact.
// ADR 0078: tabs read at 13–14 px, and a phone gets a 40 px target.
const SEGMENT_SIZE = {
  sm: 'px-2.5 py-1 text-xs font-medium min-h-7 pointer-coarse:min-h-10 max-sm:min-h-10',
  md: 'px-3 py-1.5 text-sm font-medium min-h-8 pointer-coarse:min-h-10 max-sm:min-h-10',
} as const

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
  ariaLabel,
  size = 'md',
  wrap = false,
  scrollable = false,
  disabled = false,
  className = '',
  appearance = 'segments',
}: SegmentedControlProps<T>) {
  // One overflow behaviour for every strip that scrolls (lib/useEdgeFade, ui/strip-scroll): a
  // fade and an arrow at each edge with more past it, and the chosen tab or segment brought into
  // the strip's view (a link to ?view=holds opened with the chosen tab off screen). Walk r8 #47
  // added the fade; walk r9 found it read as a cut word at 390 px, so the arrow joined it.
  const fade = useEdgeFade<HTMLDivElement>(`${appearance}:${scrollable}:${options.length}`, { selected: value })
  if (appearance === 'tabs') {
    return (
      <StripScrollFrame fade={fade} className={className}>
      <div ref={fade.ref} data-more={fade.more || undefined} role="tablist" aria-label={ariaLabel ?? label} aria-disabled={disabled || undefined} data-segment-appearance="tabs" className={`${TAB_STRIP_CLASS} ${fade.className}${disabled ? ' opacity-40' : ''}`}>
        {options.map((opt) => {
          const active = opt.id === value
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={disabled}
              onClick={() => {
                if (!disabled) onChange(opt.id)
              }}
              className={`${TAB_CLASS} ${active ? TAB_ACTIVE_CLASS : TAB_IDLE_CLASS}`}
            >
              {opt.label}
              {opt.count !== undefined && <span className="tabular-nums text-fg-muted">{opt.count}</span>}
            </button>
          )
        })}
      </div>
      </StripScrollFrame>
    )
  }
  const track = (
    <div
      role="radiogroup"
      aria-label={ariaLabel ?? label}
      aria-disabled={disabled || undefined}
      // w-max: the scroll strip's track sizes to its segments, so the border
      // and background wrap every tab instead of being clipped to the
      // viewport while the tabs overflow it.
      // self-start: in a column stack the track hugs its tabs instead of stretching into a full-width grey bar.
      className={`${wrap ? 'flex flex-wrap' : scrollable ? 'inline-flex w-max flex-nowrap' : SEGMENT_TRACK_DEFAULT} max-w-full self-start items-center gap-0.5 rounded-lg border border-edge-subtle bg-segment-track p-0.5 ${disabled ? 'opacity-40 ' : ''}${className}`}
    >
      {options.map((opt) => {
        const active = opt.id === value
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => {
              if (disabled) return
              onChange(opt.id)
            }}
            // Selected = a raised tile (segment-active surface, accent inset
            // edge, card shadow) on the sunken track, not the filled brand
            // action colour (it competed with the page's one primary button
            // (a selected tab beside "Add to Cursor")) and not a tinted word (owner 2026-11-27: the old accent wash
            // read as highlighted text). Inset ring so the segment doesn't grow.
            // whitespace-nowrap keeps a two-word label (and its count) on one
            // line; shrink-0 stops the scroll strip's flex items from being
            // squeezed to the viewport width instead of scrolling (Settings
            // tabs at 390px, 2026-10-25).
            className={`${SEGMENT_SIZE[size]} ${scrollable ? 'shrink-0 ' : ''}whitespace-nowrap rounded-sm motion-safe:transition-[transform,opacity] motion-safe:duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 motion-safe:active:scale-[0.97] ${
              active
                ? 'bg-segment-active text-fg font-semibold inset-ring inset-ring-accent-edge shadow-card'
                : 'text-fg-secondary hover:text-fg hover:bg-segment-active/60'
            }`}
          >
            {opt.label}
            {opt.count !== undefined && (
              // Full token: brand-foreground/80 on brand-subtle is 3.8:1 in light mode.
              <span className={`ml-1 tabular-nums ${active ? 'text-accent-foreground' : 'text-fg-faint'}`}>
                {opt.count}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )

  if (!label) {
    if (scrollable) {
      return (
        <StripScrollFrame fade={fade}>
          <div ref={fade.ref} data-more={fade.more || undefined} className={`max-w-full overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${fade.className}`}>
            {track}
          </div>
        </StripScrollFrame>
      )
    }
    return track
  }
  if (scrollable) {
    return (
      <StripScrollFrame fade={fade} className="inline-block">
        <div ref={fade.ref} data-more={fade.more || undefined} className={`inline-flex max-w-full items-center gap-1.5 overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${fade.className}`}>
          <span className="shrink-0 text-3xs text-fg-secondary font-semibold">{label}</span>
          {track}
        </div>
      </StripScrollFrame>
    )
  }
  return (
    <div className="inline-flex max-w-full items-center gap-1.5 max-sm:flex-wrap">
      <span className="shrink-0 text-3xs text-fg-secondary font-semibold">{label}</span>
      {track}
    </div>
  )
}

/* ── Btn (primary / ghost / danger / success variants) ──────────────────── */

interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * Visual intent.
   *  - `primary`: default brand action.
   *  - `accent`:  accent-hued filled CTA (integration connect, post comment) —
   *               a deliberately different hue from the brand primary.
   *  - `ghost`:   neutral secondary actions (Refresh, Back, View details).
   *  - `link`:    a secondary action as text (Forgot your password?, Back).
   *  - `linkAccent`: the page's next step as text, in the accent ink (Sign up).
   *  - `cancel`:  dismiss / cancel / close — red affordance (not destructive-primary).
   *  - `danger`:  destructive / irreversible (Delete, Reject, Revoke,
   *               Disconnect, Uninstall, Flag, Dismiss report).
   *  - `success`: forward / un-blocking action (Complete, Approve, Retry —
   *               anything that progresses the user through their
   *               workflow). Mirrors the `ok` semantic token. Triage is
   *               not success: use `intent="triage"` (amber).
   *  - `fix` / `triage`: the intent fills; prefer the `intent` prop.
   */
  variant?: 'primary' | 'accent' | 'ghost' | 'invisible' | 'tonal' | 'caution' | 'link' | 'linkAccent' | 'cancel' | 'danger' | 'destructive' | 'success' | 'fix' | 'triage'
  /**
   * What the action does, mapped to one colour console-wide
   * (lib/actionIntent.ts): `fix` red, `triage` amber, `primary` brand,
   * `neutral` ghost, `destructive` red confirm. Wins over `variant`.
   * Row and inline actions use this, never per-page classes.
   */
  intent?: ActionIntent
  /**
   * It opens another site (Stripe, GitHub, Slack, Linear), so it shows the external-link icon and nobody expects
   * it to stay in Mushi. Default: an `href` to another origin (http, https or //). A relative path, a #anchor
   * and a mailto: link stay in Mushi or the mail app. A button that calls
   * `window.open` or sets `window.location.href` in its own handler must say it (check:button-kinds).
   */
  external?: boolean
  /**
   * What KIND of action this is (lib/buttonKind.ts, ADR 0130): its hue, icon and press motion.
   * `variant` then only says how strong it is: primary = filled, ghost = tinted, link = words.
   * Required on every new Btn (check:button-kinds).
   */
  kind?: ButtonKind
  /** A more exact icon for the same kind (`refresh` on `bring`); `none` when the button is already an icon. */
  glyph?: ButtonGlyph
  size?: 'sm' | 'md'
  children: ReactNode
  /** When true, swaps the leading area for a spinner and disables the
   *  button. Use this instead of toggling text manually so loading state
   *  is consistent across the app. */
  loading?: boolean
  /** Optional icon rendered before children. Sized to match the variant. */
  leadingIcon?: ReactNode
  /**
   * In-app route. Renders the button as a router link, so a navigation CTA
   * is one Tab stop. `<Link><Btn/></Link>` nests a button in a link: two
   * stops for one action, and invalid HTML. A disabled or loading Btn stays
   * a button, since a link cannot be disabled.
   */
  to?: string
  /**
   * External URL, opened in a new tab. Same reason as `to`: `<a><Btn/></a>`
   * nests a button in a link (two Tab stops, invalid HTML).
   */
  href?: string
}

const BTN_BASE =
  'inline-flex items-center justify-center font-medium rounded-md ' +
  'disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface ' +
  // Forced colours drop box-shadows: the focus ring and every inset edge (FORCED_EDGE).
  'forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-offset-2 ' +
  'motion-safe:transition-opacity motion-safe:duration-150'

/** A real border in Windows forced colours. A destructive button keeps its own dashed one. */
const FORCED_EDGE: Record<ButtonStrength, string> = { main: 'forced-colors:border-2', second: 'forced-colors:border', third: '' }

// Same hit-area floor as SEGMENT_SIZE: sm reached ~22px at compact density.
// ADR 0078: a 40 px target on a phone (max-sm / coarse pointer). ADR 0081: at least 32 px on a desktop.
const BTN_SIZES = {
  sm: 'px-2.5 py-1 text-xs gap-1.5 min-h-8 pointer-coarse:min-h-10 max-sm:min-h-10 max-sm:min-w-10',
  md: 'px-3.5 py-2 text-sm gap-2 min-h-9 max-sm:min-h-10 max-sm:min-w-10',
} as const

// Expressive control set (2026-07 expressive pass): the primary action is a
// brand gradient with a hover glow ring; secondary variants keep their tonal
// identity but gain a matching glow on hover. All effects route through
// --gradient-*/--shadow-*-glow tokens (theme-tokens.css), which are derived
// from the semantic brand/danger/ok oklch tokens — so white-label overrides
// and light/dark theme swaps cascade through automatically.
const BTN_VARIANTS = {
  // `bg-(image:--var)`, NOT `bg-[var(--var)]`. In Tailwind v4 the square-
  // bracket form is typed as a *color* and compiles to `background-color:
  // var(--gradient-brand)` — an invalid color, so the declaration is dropped
  // and the button paints nothing. That left the primary CTA (Sign in, Save,
  // Dispatch fix) as near-white text on the bare page. The parenthesis form
  // with an `image:` hint is the documented way to feed a gradient custom
  // property to a background utility, and compiles to `background-image`.
  // Keep `bg-brand` underneath so the button still has a solid, legible fill
  // if the gradient token is ever missing.
  primary:
    'bg-brand bg-(image:--gradient-brand) text-brand-fg hover:brightness-95',
  accent:
    'bg-accent bg-(image:--gradient-accent) text-fg-on-accent',
  ghost:
    'border border-edge text-fg-secondary hover:bg-surface-overlay hover:text-fg hover:border-fg-muted',
  // A toolbar icon button with no box (owner 2026-12-06: the header's bordered pills read as AI slop;
  // Primer's "invisible" IconButton, Atlassian top-nav items). Its open state is the panel it opens:
  // aria-expanded or aria-pressed paints the same fill as hover.
  invisible:
    'text-fg-muted hover:bg-surface-overlay hover:text-fg aria-expanded:bg-surface-overlay aria-expanded:text-fg aria-pressed:bg-surface-overlay aria-pressed:text-fg',
  // A secondary action as text (ADR 0099: one primary per section, the rest are links).
  link:
    'text-fg-secondary underline decoration-edge underline-offset-2 hover:text-fg hover:decoration-fg-muted px-0!',
  // The page's next step as text ("Don't have an account? Sign up"): accent ink, never grey (lead, 2026-12-05).
  linkAccent: `${LINK_ACCENT} px-0!`,
  // Emphasis scale (owner 2026-12-06, Material 3: filled > tonal > outlined > text): primary is the
  // one filled CTA; a row's or card's recommended action is TONAL in its intent: success (positive,
  // e.g. close as fixed), caution (answer, retry), danger (remove), tonal (neutral). Labels stay;
  // colour supports them.
  tonal: `${CHIP_TONE.neutral} hover:brightness-95`,
  caution: `${CHIP_TONE.warn} hover:brightness-105`,
  // Tinted buttons take the chip recipe (fill + ink + inset edge) and lift on hover.
  cancel: `${CHIP_TONE.danger} hover:brightness-110`,
  danger: `${CHIP_TONE.danger}`,
  success: `${CHIP_TONE.ok}`,
  // Intent fills (lib/actionIntent.ts): the severity hues as solid buttons.
  fix:
    'bg-danger text-danger-fg font-semibold inset-ring inset-ring-danger-edge',
  triage:
    'bg-warn-fill text-warn-fill-fg font-semibold inset-ring inset-ring-warn-edge hover:brightness-105',
  // The confirm of a dialog that cannot be undone: a solid danger fill, so it never looks like Cancel.
  destructive:
    'bg-danger text-danger-fg border border-danger/55 font-semibold',
}

/**
 * Btn's classes for an element that cannot be a `Btn` (a popover trigger that
 * owns its ref, a table-cell link). Same recipe, so an intent looks the same
 * everywhere.
 */
export function btnClassName({
  intent,
  variant = 'primary',
  size = 'sm',
  className = '',
}: {
  intent?: ActionIntent
  variant?: keyof typeof BTN_VARIANTS
  size?: keyof typeof BTN_SIZES
  className?: string
}): string {
  const v = intent ? ACTION_INTENT_VARIANT[intent] : variant
  return `${BTN_BASE} ${FORCED_EDGE[strengthOf(v)]} ${BTN_SIZES[size]} ${BTN_VARIANTS[v]} ${className}`.trim()
}

/**
 * A row action's intent as a small sealed icon, for the quiet row button (ADR 0081): every row's
 * action keeps the same outline `sm` button, and the seal keeps the owner's hues (2026-11-27: Fix
 * red, Triage yellow) without a filled block per row. It was a bare dot until ADR 0130: a dot
 * told Fix from Triage by colour alone. Neutral and primary intents draw nothing.
 */
export function IntentDot({ intent }: { intent: ActionIntent }) {
  if (intent !== 'fix' && intent !== 'triage') return null
  const spec = BUTTON_KINDS[intent]
  return (
    <span aria-hidden="true" className={`grid size-4.5 shrink-0 place-items-center rounded-full ${spec.cellOn.rest}`} data-intent={intent}>
      <ButtonGlyphIcon name={spec.glyph} size={12} />
    </span>
  )
}

/** The kinds an `intent` already names. `primary` and `neutral` say strength, not kind. */
const INTENT_KIND: Partial<Record<ActionIntent, ButtonKind>> = { fix: 'fix', triage: 'triage', destructive: 'destructive' }

/** 44 px on touch for a button with a kind. Width too: some are one icon. */
/** A disabled button with a kind: no hue, the label at the muted ink (contrast tested), never faded. */
const DISABLED_BOX = 'disabled:opacity-100 bg-surface-raised text-fg-muted'
const DISABLED_CELL = 'bg-surface-overlay text-fg-muted'

const KIND_TOUCH = 'max-sm:min-h-11 max-sm:min-w-11 pointer-coarse:min-h-11'

/** "Open →", "← Back" and "History ▾" already carry their arrow. */
const hasArrow = (children: ReactNode) => /^\s*[←‹▸▾▶]|[→›↗▴▾▲▼×]\s*$/.test(Array.isArray(children) ? children.filter((c) => typeof c === 'string').join('') : typeof children === 'string' ? children : '')

export function Btn({
  variant: variantProp = 'primary',
  intent,
  kind: kindProp,
  glyph,
  external: externalProp,
  size = 'md',
  children,
  className = '',
  loading,
  leadingIcon,
  disabled,
  to,
  href,
  ...rest
}: BtnProps) {
  const variant = intent ? ACTION_INTENT_VARIANT[intent] : variantProp
  const kind = kindProp ?? (intent ? INTENT_KIND[intent] : undefined)
  // A link inside a sentence ("Sign up") keeps its accent ink and takes no chevron (lead, 2026-12-05).
  const sentenceLink = kind === 'open' && variant === 'linkAccent'
  // On every Btn, kind or not: a test asks for "the one main button" by this, not by a colour class.
  const strength = strengthOf(variant, kind)
  const external = externalProp ?? (!!href && /^(https?:)?\/\//i.test(href))
  const isDisabled = disabled || loading

  let classes = `${BTN_BASE} ${FORCED_EDGE[strength]} ${BTN_SIZES[size]} ${BTN_VARIANTS[variant]} ${className}`
  let content: ReactNode = (
    <>
      {loading ? <BtnSpinner size={size} /> : leadingIcon}
      {children}
    </>
  )
  if (kind && !sentenceLink) {
    const spec = BUTTON_KINDS[kind]
    const name = glyph ?? spec.glyph
    const px = size === 'md' ? 14 : 12
    // An external link shows the external-link icon after its words, in place of the chevron.
    const icon = leadingIcon || (name === 'none' || (external && !spec.cell) ? null : <ButtonGlyphIcon name={name} size={px} />)
    // A tinted button's cell runs its full height at the left edge. A filled button's cell is inset, so
    // the button keeps its outline on a white page. A words-only button gets a round seal: a square one
    // with a check looked like a ticked checkbox.
    const cell = spec.cell && icon != null && !(kind === 'bring' && strength === 'third')
    const flush = cell && strength !== 'third'
    const trailing = !external && !spec.cell && !leadingIcon && (name === 'chevron' || name === 'down')
    const mark = loading ? <BtnSpinner size={size} /> : icon
    const pad = flush ? `relative overflow-hidden ${size === 'md' ? 'pl-10!' : 'pl-8!'}` : kind === 'bring' && strength === 'third' ? 'px-1.5!' : strength === 'third' && variant !== 'invisible' ? 'px-0!' : ''
    // Disabled: grey and readable (4.5:1), never a faded colour: a person sees the button before it can be pressed.
    const box = disabled ? `${DISABLED_BOX} ${strength === 'third' ? '' : 'inset-ring inset-ring-neutral-edge'}` : spec.box[strength]
    classes = `${BTN_BASE} ${FORCED_EDGE[strength]} ${BTN_SIZES[size]} ${KIND_TOUCH} ${box} ${pad} ${className}`
    content = (
      <>
        {cell ? (
          <span
            aria-hidden="true"
            className={`grid place-items-center overflow-hidden ${!flush ? 'size-4.5 shrink-0 rounded-full' : strength === 'main' ? `absolute inset-y-1 left-1 rounded-sm ${size === 'md' ? 'w-7' : 'w-5.5'}` : `absolute inset-y-0 left-0 ${size === 'md' ? 'w-7.5' : 'w-6'}`} ${disabled ? DISABLED_CELL : strength === 'main' ? spec.cellOn.main : spec.cellOn.rest}`}
          >
            <span data-button-glyph="" className="grid place-items-center">{mark}</span>
          </span>
        ) : loading ? (
          <BtnSpinner size={size} />
        ) : trailing || icon == null ? null : (
          <span data-button-glyph="" aria-hidden="true" className="grid place-items-center">{icon}</span>
        )}
        {children}
        {external && !loading && !hasArrow(children) ? <span data-button-glyph="" aria-hidden="true" className="grid place-items-center"><ButtonGlyphIcon name="external" size={px} /></span> : null}
        {trailing && !loading && !hasArrow(children) ? <span data-button-glyph="" aria-hidden="true" className="grid place-items-center">{icon}</span> : null}
      </>
    )
  }

  if (href && !isDisabled) {
    const { type: _type, form: _form, formAction: _formAction, ...anchorRest } = rest
    return (
      <a
        data-button-kind={kind}
        data-button-strength={strength}
        {...(anchorRest as unknown as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={classes}
      >
        {content}
      </a>
    )
  }
  if (to && !isDisabled) {
    // Button-only attributes (type, form*) have no meaning on a link.
    const { type: _type, form: _form, formAction: _formAction, ...anchorRest } = rest
    return (
      <Link
        data-button-kind={kind}
        data-button-strength={strength}
        {...(anchorRest as unknown as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
        to={to}
        className={classes}
      >
        {content}
      </Link>
    )
  }
  return (
    <button className={classes} disabled={isDisabled} aria-busy={loading || undefined} data-button-kind={kind} data-button-strength={strength} {...rest}>
      {content}
    </button>
  )
}

function BtnSpinner({ size }: { size: 'sm' | 'md' | 'icon' }) {
  const dim = size === 'md' ? 'h-3.5 w-3.5' : 'h-3 w-3'
  return (
    <svg
      className={`motion-safe:animate-mushi-stamp-spin ${dim}`}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
      />
    </svg>
  )
}

/** Icon-only refresh — page headers and setup banners. */
export function RefreshIconButton({
  onClick,
  loading,
  disabled,
  label = 'Refresh',
  className = '',
  showWord = false,
}: {
  onClick: () => void
  loading?: boolean
  disabled?: boolean
  label?: string
  className?: string
  /** Say "Refresh" beside the icon (a page header with room for it; Screens check 2026-12-05). */
  showWord?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      aria-label={label}
      aria-busy={loading || undefined}
      title={label}
      data-button-kind="bring"
      className={`inline-flex items-center justify-center gap-1.5 h-8 max-sm:h-10 ${showWord ? 'px-2 text-xs max-sm:min-w-10' : 'w-8 max-sm:w-10'} rounded-sm text-act-bring-foreground hover:bg-surface-overlay motion-safe:transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
    >
      {loading ? (
        <BtnSpinner size="icon" />
      ) : (
        <svg
          viewBox="0 0 16 16"
          width={14}
          height={14}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M1.5 8A6.5 6.5 0 0 1 14 5.5" />
          <path d="M14.5 8A6.5 6.5 0 0 1 2 10.5" />
          <polyline points="12 3.5 14 5.5 12 7.5" />
          <polyline points="4 8.5 2 10.5 4 12.5" />
        </svg>
      )}
      {showWord ? <span aria-hidden="true">Refresh</span> : null}
    </button>
  )
}

/* ── Form-control state matrix (Input / SelectField / Textarea share these)
 *  default → hover → focus-visible → invalid → disabled, always with the
 *  brand ring at 60% opacity for AAA-friendly contrast on dark surfaces. */

/** Shared focus ring for ad-hoc inputs that bypass `<Input />`. */
const FIELD_FOCUS =
  'focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:shadow-brand-glow-sm'

const FIELD_BASE =
  'w-full bg-surface-raised border border-edge-subtle rounded-sm px-2.5 py-1.5 text-sm text-fg ' +
  'placeholder:text-fg-faint/60 hover:border-edge ' +
  `${FIELD_FOCUS} ` +
  'aria-[invalid=true]:border-danger aria-[invalid=true]:ring-danger/40 ' +
  'disabled:opacity-50 disabled:cursor-not-allowed ' +
  'motion-safe:transition-[transform,opacity] motion-safe:duration-150'

const FIELD_LABEL = 'text-xs text-fg-muted mb-1 block font-medium'
const FIELD_ERROR = 'mt-1 text-2xs text-danger'
const FIELD_WARN = 'mt-1 text-2xs text-warn'

/* ── Input ──────────────────────────────────────────────────────────────── */

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string
  /** Inline error message rendered below the field. Setting this also
   *  flips `aria-invalid` so the brand ring becomes a danger ring. */
  error?: string
  /** Short hover-only hint (legacy). Renders an italic "i" next to the
   *  label that shows the string in a single-line Tooltip. Use `helpId`
   *  for anything longer than ~10 words. */
  tooltip?: string
  /** Id into `apps/admin/src/lib/configDocs.ts`. When set, the "i" icon
   *  opens a click-to-explain popover with the dictionary entry's full
   *  5-section card. Wins over `tooltip` if both are provided. */
  helpId?: string
  /** Pure validator from `lib/validators.ts`. Runs on blur (not on every
   *  keystroke — that's a known UX anti-pattern), and re-runs on change
   *  ONLY after the field has been blurred once, so the user gets live
   *  correctness feedback while editing without being yelled at the
   *  moment the cursor lands. The explicit `error` prop still wins —
   *  callers can use it for server-side validation that happens after
   *  Save and shouldn't be silently overwritten. */
  validate?: (value: string) => { message: string; severity?: 'error' | 'warn' } | null
  /** Internal: render as a secret field. Use `<SecretInput>` instead. */
  secret?: boolean
  /** Classes for the outer label, the element a flex row sizes. `className`
   *  styles the <input> itself, so `className="flex-1"` never widened the
   *  field (Research's query box stayed narrow at 1440, 2026-10-28). */
  containerClassName?: string
}

/**
 * Attributes that keep browsers and password managers away from a field that
 * holds an API key, token or webhook secret. A `type="password"` field makes
 * Chrome, 1Password, LastPass and Bitwarden offer to save the value as the
 * site login ("Update login details?"), so secrets use `type="text"` masked
 * with CSS instead. `data-mushi-mask` keeps the value redacted in the
 * console's own screenshot capture, which used to rely on type="password".
 */
const SECRET_FIELD_ATTRS = {
  autoComplete: 'off',
  'data-mushi-mask': '',
  spellCheck: false,
  autoCapitalize: 'off',
  autoCorrect: 'off',
  'data-1p-ignore': '',
  'data-lpignore': 'true',
  'data-bwignore': '',
  'data-form-type': 'other',
} as const

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, className = '', containerClassName = '', id, error, tooltip, helpId, validate, onBlur, onChange, type, secret, ...rest },
  ref,
) {
  const inputId = id ?? label?.toLowerCase().replace(/\s+/g, '-')
  const [touched, setTouched] = useState(false)
  const [localResult, setLocalResult] = useState<{ message: string; severity?: 'error' | 'warn' } | null>(null)
  const [reveal, setReveal] = useState(false)
  const value = (rest.value ?? '') as string

  // Re-validate on `value` change AFTER the field has been blurred once,
  // so live edits clear the error as soon as the user types something
  // valid. Before blur, suppress validation entirely — premature errors
  // are the #1 form-validation UX complaint.
  useEffect(() => {
    if (!touched || !validate) return
    setLocalResult(validate(typeof value === 'string' ? value : String(value)))
  }, [value, touched, validate])

  // The visible message: explicit `error` prop > local async validator.
  const visibleError = error ?? (localResult?.severity !== 'warn' ? localResult?.message : undefined)
  const visibleWarn = !visibleError && localResult?.severity === 'warn' ? localResult.message : undefined

  // Reveal-toggle: only renders for password inputs. We swap the rendered
  // `type` between 'password' and 'text' rather than touching the prop on
  // the DOM node directly so React's controlled-input bookkeeping stays
  // happy. Right-padded so the eye button never overlaps the value.
  const isPassword = type === 'password'
  // Secret fields stay `type="text"` and are masked with CSS, so no password
  // manager treats them as a login.
  const hasRevealToggle = isPassword || secret === true
  const renderedType = secret ? 'text' : isPassword && reveal ? 'text' : type
  const maskClass = secret && !reveal ? '[-webkit-text-security:disc]' : ''
  const inputClassName = `${FIELD_BASE} ${hasRevealToggle ? 'pr-9' : ''} ${secret ? 'font-mono' : ''} ${maskClass} ${className}`

  return (
    // htmlFor: a help button (helpId) inside the label is a labelable element,
    // so without it the label named that button and the field read only as
    // its placeholder to screen readers.
    <label htmlFor={inputId} className={`block ${containerClassName}`}>
      {label && (
        <span className={`${FIELD_LABEL} flex items-center gap-1`}>
          {label}
          <LabelHelp helpId={helpId} tooltip={tooltip} />
        </span>
      )}
      <span className={hasRevealToggle ? 'relative block' : undefined}>
        <input
          ref={ref}
          id={inputId}
          type={renderedType}
          aria-invalid={visibleError ? true : undefined}
          className={inputClassName}
          {...(secret ? SECRET_FIELD_ATTRS : {})}
          {...rest}
          onBlur={(e) => {
            if (!touched) setTouched(true)
            if (validate) setLocalResult(validate(e.target.value))
            onBlur?.(e)
          }}
          onChange={(e) => {
            onChange?.(e)
          }}
        />
        {hasRevealToggle && (
          <button
            type="button"
            onClick={(e) => {
              // The Input is wrapped in a <label>, so an unhandled click on
              // this button would bubble up and re-target the input (label
              // semantics). preventDefault + stopPropagation keeps the
              // toggle local to the eye button.
              e.preventDefault()
              e.stopPropagation()
              setReveal((v) => !v)
            }}
            onMouseDown={(e) => e.preventDefault()}
            aria-label={
              secret ? (reveal ? 'Hide value' : 'Show value') : reveal ? 'Hide password' : 'Show password'
            }
            aria-pressed={reveal}
            className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-fg-faint hover:text-fg-muted focus-visible:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 rounded-sm motion-safe:transition-opacity"
          >
            {reveal ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                <line x1="1" y1="1" x2="23" y2="23" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            )}
          </button>
        )}
      </span>
      {visibleError && <p className={FIELD_ERROR}>{visibleError}</p>}
      {visibleWarn && <p className={FIELD_WARN}>{visibleWarn}</p>}
    </label>
  )
})

type SecretInputProps = Omit<InputProps, 'type' | 'secret' | 'autoComplete'>

/**
 * The one field for API keys, tokens and webhook secrets: masked text with a
 * Show toggle, autocomplete, spellcheck and every password manager turned
 * off. Real account passwords (sign-in, reset) keep `<Input type="password">`.
 */
export const SecretInput = forwardRef<HTMLInputElement, SecretInputProps>(function SecretInput(
  props,
  ref,
) {
  return <Input ref={ref} {...props} secret />
})

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string
  children: ReactNode
  error?: string
  /** Short hover-only hint (legacy). Renders an italic "i" next to the
   *  label. */
  tooltip?: string
  /** Id into `apps/admin/src/lib/configDocs.ts`. When set, opens the rich
   *  click-to-explain popover. Wins over `tooltip`. */
  helpId?: string
}

export function SelectField({ label, children, className = '', error, tooltip, helpId, ...rest }: SelectFieldProps) {
  return (
    <label className="block">
      {label && (
        <span className={`${FIELD_LABEL} flex items-center gap-1`}>
          {label}
          <LabelHelp helpId={helpId} tooltip={tooltip} />
        </span>
      )}
      <select
        aria-invalid={error ? true : undefined}
        className={`${FIELD_BASE} ${className}`}
        {...rest}
      >
        {children}
      </select>
      {error && <p className={FIELD_ERROR}>{error}</p>}
    </label>
  )
}

/* ── Checkbox ──────────────────────────────────────────────────────────── */

interface CheckboxProps {
  label: string
  checked?: boolean
  onChange?: (checked: boolean) => void
  disabled?: boolean
  /** Short hover-only hint (legacy). */
  tooltip?: string
  /** Id into `apps/admin/src/lib/configDocs.ts`. */
  helpId?: string
}

export function Checkbox({ label, checked, onChange, disabled, tooltip, helpId }: CheckboxProps) {
  return (
    <label className={`group inline-flex items-center gap-2 cursor-pointer ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange?.(e.target.checked)}
        disabled={disabled}
        className="h-3.5 w-3.5 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface motion-safe:transition-opacity"
      />
      <span className="inline-flex items-center gap-1 text-xs text-fg-secondary group-hover:text-fg select-none motion-safe:transition-opacity">
        {label}
        <LabelHelp helpId={helpId} tooltip={tooltip} />
      </span>
    </label>
  )
}

/* ── Toggle ────────────────────────────────────────────────────────────── */

interface ToggleProps {
  label?: string
  /** Accessible name when the toggle is used without a visible `label`. */
  ariaLabel?: string
  checked?: boolean
  onChange?: (checked: boolean) => void
  disabled?: boolean
  /** Short hover-only hint (legacy). */
  tooltip?: string
  /** Id into `apps/admin/src/lib/configDocs.ts`. */
  helpId?: string
}

export function Toggle({ label, ariaLabel, checked, onChange, disabled, tooltip, helpId }: ToggleProps) {
  return (
    <label className={`inline-flex items-center gap-2 cursor-pointer ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel}
        onClick={() => onChange?.(!checked)}
        disabled={disabled}
        // On a phone the switch keeps its look and gets a 40px tap area around it (ADR 0078);
        // on a desktop the button is the track, as before.
        className="relative inline-flex shrink-0 items-center justify-center rounded-full motion-safe:transition-[transform,opacity] motion-safe:duration-[var(--duration-fast)] motion-safe:ease-stamp motion-safe:active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface max-sm:-my-2.5 max-sm:min-h-10 max-sm:min-w-10"
      >
        <span
          aria-hidden="true"
          // Forced colours drop fills, so on and off draw the same outline unless the switch paints its own state.
          className={`pointer-events-none relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border forced-colors:forced-color-adjust-none forced-colors:border-[CanvasText] ${checked ? 'bg-accent border-accent/60 forced-colors:bg-[Highlight]' : 'bg-surface-raised border-edge hover:border-edge forced-colors:bg-[Canvas]'}`}
        >
          <span
            // On: the brand's own foreground on the brand track. A dark knob on
            // brand red read as an error state rather than "on" (2026-10-06).
            className={`pointer-events-none inline-flex items-center justify-center h-4 w-4 rounded-full shadow-card motion-safe:transition-transform motion-safe:duration-[var(--duration-fast)] motion-safe:ease-stamp ${checked ? 'translate-x-4 bg-brand-fg forced-colors:bg-[HighlightText]' : 'translate-x-0.5 bg-fg forced-colors:bg-[CanvasText]'}`}
          />
        </span>
      </button>
      {label && (
        <span className="inline-flex items-center gap-1 text-xs text-fg-secondary select-none">
          {label}
          <LabelHelp helpId={helpId} tooltip={tooltip} />
        </span>
      )}
    </label>
  )
}

/* ── Textarea ──────────────────────────────────────────────────────────── */

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string
  error?: string
  /** Short hover-only hint (legacy). */
  tooltip?: string
  /** Id into `apps/admin/src/lib/configDocs.ts`. */
  helpId?: string
  /** Same blur-then-live validation contract as `<Input validate={…} />`.
   *  See InputProps.validate for the full rationale. */
  validate?: (value: string) => { message: string; severity?: 'error' | 'warn' } | null
}

export function Textarea({ label, className = '', id, error, tooltip, helpId, validate, onBlur, ...rest }: TextareaProps) {
  const textareaId = id ?? label?.toLowerCase().replace(/\s+/g, '-')
  const [touched, setTouched] = useState(false)
  const [localResult, setLocalResult] = useState<{ message: string; severity?: 'error' | 'warn' } | null>(null)
  const value = (rest.value ?? '') as string

  useEffect(() => {
    if (!touched || !validate) return
    setLocalResult(validate(typeof value === 'string' ? value : String(value)))
  }, [value, touched, validate])

  const visibleError = error ?? (localResult?.severity !== 'warn' ? localResult?.message : undefined)
  const visibleWarn = !visibleError && localResult?.severity === 'warn' ? localResult.message : undefined

  return (
    <label className="block">
      {label && (
        <span className={`${FIELD_LABEL} flex items-center gap-1`}>
          {label}
          <LabelHelp helpId={helpId} tooltip={tooltip} />
        </span>
      )}
      <textarea
        id={textareaId}
        aria-invalid={visibleError ? true : undefined}
        className={`${FIELD_BASE} resize-y min-h-20 ${className}`}
        {...rest}
        onBlur={(e) => {
          if (!touched) setTouched(true)
          if (validate) setLocalResult(validate(e.target.value))
          onBlur?.(e)
        }}
      />
      {visibleError && <p className={FIELD_ERROR}>{visibleError}</p>}
      {visibleWarn && <p className={FIELD_WARN}>{visibleWarn}</p>}
    </label>
  )
}

/* ── EmptyState ─────────────────────────────────────────────────────────── */

interface EmptyStateProps {
  /** Status line — short statement of what the user is looking at right now. */
  title: string
  /** Learning cue — explain why this is empty + what the user can do. */
  description?: string
  /** Primary action ("direct path") — Btn or Link styled component. */
  action?: ReactNode
  /**
   * Optional inline learning cues. Rendered as a tight bullet list under the
   * description so the user can see "what should I try?" without navigating
   * away. Follows the third leg of NN/G's empty-state guidelines (status +
   * learning cue + direct path).
   */
  hints?: string[]
  /** Optional small icon glyph rendered above the title. */
  icon?: ReactNode
}

/**
 * Editorial empty state — the "hero" variant: dashed-border card, branded
 * 44px icon stamp, and a large serif title. Use this for full-page or
 * full-card empty states where the missing data deserves a moment of
 * attention (e.g. /reports with no reports yet, /audit with no entries,
 * /health with no LLM calls). Callers MUST pass an explicit `icon` —
 * the editorial treatment without one would render a stranded icon box.
 *
 * For compact/inline empty states inside tables, sub-sections, or stacked
 * cards, use the `EmptyState` wrapper below instead — it auto-falls back
 * to a minimal, icon-less, small-text variant when `icon` is omitted.
 */
function EditorialEmptyState({ title, description, action, hints, icon }: EmptyStateProps) {
  return (
    <div className="py-3 text-left" data-testid="empty-state">
      {icon && (
        <div
          aria-hidden="true"
          className="mb-3 grid h-11 w-11 place-items-center rounded-sm font-mono bg-brand/12 text-brand border border-brand/28 shadow-[inset_0_-3px_0_var(--color-brand)]"
        >
          {icon}
        </div>
      )}
      <p className="text-sm font-semibold leading-snug text-fg">{title}</p>
      {description && (
        <p className="text-fg-muted text-xs mt-2 max-w-prose leading-relaxed text-pretty wrap-break-word">
          {description}
        </p>
      )}
      {hints && hints.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-left text-xs text-fg-secondary">
          {hints.map((hint) => (
            <li key={hint}>{hint}</li>
          ))}
        </ul>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

/**
 * Compact empty state — the original minimal variant: plain card, no icon
 * block, small muted title. Designed for inline contexts like an empty
 * table body, a sub-section inside a larger Card, or a stacked list where
 * an editorial hero would be visually overpowering. This is the variant
 * `EmptyState` falls back to when no `icon` is provided.
 */
function CompactEmptyState({ title, description, action, hints }: EmptyStateProps) {
  return (
    <div className="py-3 text-left" data-testid="empty-state">
      <p className="text-fg-muted text-sm">{title}</p>
      {description && (
        <p className="text-fg-muted text-xs mt-2 max-w-prose leading-relaxed text-pretty wrap-break-word">
          {description}
        </p>
      )}
      {hints && hints.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-left text-xs text-fg-secondary">
          {hints.map((hint) => (
            <li key={hint}>{hint}</li>
          ))}
        </ul>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

/**
 * Smart empty-state wrapper. Routes to the editorial hero variant when an
 * `icon` is provided (explicit opt-in: "this empty state deserves the
 * spotlight") and falls back to the compact, minimal variant otherwise —
 * preserving the long-standing "no icon = no icon box" behavior that 20+
 * inline call sites (CompliancePage residency/DSAR/policy lists,
 * AntiGamingPage device/event lists, MarketplacePage filters, etc.) rely
 * on for density. Callers that want the editorial card without an icon
 * can still call `EditorialEmptyState` directly and pass an explicit
 * `icon` node.
 */
export function EmptyState(props: EmptyStateProps) {
  if (props.icon) {
    return <EditorialEmptyState {...props} />
  }
  return <CompactEmptyState {...props} />
}

/* ── Loading (spinner + text) ──────────────────────────────────────────── */

export function Loading({ text = 'Loading…' }: { text?: string }) {
  return (
    <div className="flex items-center gap-2 text-fg-muted text-sm py-4" role="status">
      <svg className="motion-safe:animate-spin h-4 w-4 text-fg-faint" viewBox="0 0 24 24" fill="none">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
      </svg>
      <span>{text}</span>
    </div>
  )
}
