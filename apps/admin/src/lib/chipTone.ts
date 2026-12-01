/**
 * The console's tone scale: surface tones (CHIP_TONE) and label recipes
 * (Badge, SeverityPill, StatusPill, CountBadge).
 *
 * CHIP_TONE is a tinted fill, its `*-foreground` ink and a 1px inset edge in
 * the same hue (`inset-ring inset-ring-<tone>-edge`, ADR 0071). Since ADR 0076
 * (2026-12-01) it is for SURFACES only: banners, icon wells, buttons, selected
 * tiles. A label (a state, a severity, a tag, a count, a score) is never a
 * tinted box hugging its text: it uses the label recipes below through
 * `Badge`, `SeverityPill`, `StatusPill` or `CountBadge`. The ESLint rule
 * `mushi-mushi/no-ad-hoc-tinted-chip` fails a hand-rolled `<span>` that
 * paints a tone.
 *
 * - Text on every fill clears WCAG AA (4.5:1); every edge clears 3:1; every
 *   label word clears 4.5:1 and every dot 3:1 on surface, raised and overlay,
 *   in dark, light and high contrast:
 *   packages/server/src/__tests__/console-tone-contrast.test.ts.
 * - The inset edge is Tailwind's separate inset-ring layer, not `ring-inset`:
 *   `ring-inset` would also turn every `focus-visible:ring-2` focus ring inward.
 * - Never hand-roll `bg-*-muted text-*` or `bg-ok/15 text-ok`.
 *   `pnpm check:tinted-text` fails on a tinted fill with text and no edge.
 * - Don't append `border` / `ring-1` / `inset-ring` to a recipe: it carries its edge.
 */

export const CHIP_TONE = {
  ok: 'bg-ok-muted text-ok-foreground inset-ring inset-ring-ok-edge',
  warn: 'bg-warn-muted text-warn-foreground inset-ring inset-ring-warn-edge',
  danger: 'bg-danger-muted text-danger-foreground inset-ring inset-ring-danger-edge',
  info: 'bg-info-muted text-info-foreground inset-ring inset-ring-info-edge',
  accent: 'bg-accent-muted text-accent-foreground inset-ring inset-ring-accent-edge',
  brand: 'bg-brand-subtle text-brand-foreground inset-ring inset-ring-brand-edge',
  /** Medium severity (yellow), between High's warn and Low's ok. */
  medium: 'bg-sev-medium-muted text-sev-medium-foreground inset-ring inset-ring-sev-medium-edge',
  /** An outlined tag on the panel colour, not a grey wash (ADR 0076). */
  neutral: 'bg-surface-raised text-fg-secondary inset-ring inset-ring-edge-subtle',
} as const

export type ChipToneKey = keyof typeof CHIP_TONE

/* ── Labels: Badge, SeverityPill, StatusPill, CountBadge (ADR 0076) ──────────
 *
 * 2026-12-01 (owner: "weird text floating in background color … the design
 * system of mushi console is broken"): a tinted box hugging 12px text read as
 * a highlighter mark with or without its edge (#1141 took the edge away,
 * ADR 0071 put a 3:1 edge back; the owner rejected both). A label is no
 * longer a tinted box:
 *
 * - a state or severity is a coloured dot (or glyph) and a plain word;
 * - a neutral tag (Beta, plan, branch, SHA, platform) is an outlined tag on
 *   the panel colour, never a tint;
 * - a score is a clean numeric pill with its band as a dot;
 * - a count is a plain number, or a solid pill when it needs you.
 */

/** Outlined neutral tag: panel fill, a hairline edge, 20 px tall, no tint. */
export const BADGE_TAG =
  'inline-flex min-h-5 max-w-full items-center gap-1 rounded-sm border border-edge-subtle bg-surface-raised px-1.5 py-px text-2xs leading-tight font-medium text-fg-secondary'

/** Dot + word: no box, no fill. The dot carries the hue, the word the meaning. */
export const BADGE_DOT_LABEL =
  'inline-flex max-w-full items-center gap-1.5 text-2xs leading-tight font-medium text-fg-secondary'

/** Numeric pill (scores): an opaque panel fill, so it reads over a thumbnail. */
export const BADGE_SCORE =
  'inline-flex min-h-5 shrink-0 items-center gap-1 rounded-full border border-edge-subtle bg-surface-raised px-2 py-px text-2xs leading-tight font-semibold tabular-nums text-fg'

/** The dot itself (8 px). */
export const BADGE_DOT = 'inline-block size-2 shrink-0 rounded-full'

/** Dot colour per tone: ≥ 3:1 on surface, raised and overlay (WCAG 1.4.11). */
export const DOT_TONE = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
  info: 'bg-info',
  accent: 'bg-accent',
  medium: 'bg-sev-medium-dot',
  brand: 'bg-fg-faint',
  neutral: 'bg-fg-faint',
} as const satisfies Record<ChipToneKey, string>

/** The same hues as text, for glyphs (▲ ◆ ● ○, ✓ ✕) that stand in for the dot. */
export const GLYPH_TONE = {
  ok: 'text-ok',
  warn: 'text-warn',
  danger: 'text-danger',
  info: 'text-info',
  accent: 'text-accent',
  medium: 'text-sev-medium-dot',
  brand: 'text-fg-faint',
  neutral: 'text-fg-faint',
} as const satisfies Record<ChipToneKey, string>

/**
 * A count: plain digits for inventory ("13 pages"), a solid pill for a count
 * that needs you (failed fixes). Solid, not tinted: a notification count is a
 * filled shape with its own ink (≥ 4.5:1), never a wash behind a number.
 */
export const COUNT_TONE = {
  neutral: 'text-fg-muted',
  brand: 'bg-brand text-brand-fg',
  ok: 'bg-ok text-ok-fg',
  info: 'bg-info text-info-fg',
  accent: 'bg-info text-info-fg',
  warn: 'bg-warn-fill text-warn-fill-fg',
  medium: 'bg-warn-fill text-warn-fill-fg',
  danger: 'bg-danger text-danger-fg',
} as const satisfies Record<ChipToneKey, string>

/**
 * The tone key of a CHIP_TONE class string, for `<Badge tone>` where a page
 * map still holds recipes (other consumers read the same map as classes).
 * Neutral for anything that is not a recipe.
 */
export function chipToneKeyOf(cls: string | null | undefined): ChipToneKey {
  if (!cls) return 'neutral'
  for (const key of Object.keys(CHIP_TONE) as ChipToneKey[]) {
    if (cls.includes(CHIP_TONE[key])) return key
  }
  return toneFromClassName(cls) ?? 'neutral'
}

const SOFT_RUN_TONE: Record<string, ChipToneKey> = {
  running: 'info', passed: 'ok', failed: 'danger', waiting: 'warn', slow: 'warn', idle: 'neutral', cancelled: 'neutral',
}

/**
 * The tone a legacy recipe in a `className` paints (`CHIP_TONE.*`, a
 * `bg-<tone>-muted` / `bg-st-*-soft` / `bg-<tone>/N` wash), or null when the
 * class string paints none. Lets `Badge` keep the label shapes when a page
 * still passes its own map through `className` (ADR 0076).
 */
export function toneFromClassName(cls: string): ChipToneKey | null {
  const at = ` ${cls} `
  const sem = /\sbg-(ok|warn|danger|info|accent)(?:-muted|-subtle)?(?:\/[\d.]+)?\s/.exec(at)
  if (sem) return sem[1] as ChipToneKey
  if (/\sbg-sev-medium-muted(?:\/[\d.]+)?\s/.test(at)) return 'medium'
  const soft = /\sbg-st-([a-z]+)-soft(?:\/[\d.]+)?\s/.exec(at)
  if (soft) return SOFT_RUN_TONE[soft[1]!] ?? 'neutral'
  if (/\sbg-brand(?:-subtle)?(?:\/[\d.]+)?\s/.test(at)) return 'brand'
  if (/\sbg-(?:surface-overlay|surface-raised|fg-faint|fg-muted)(?:\/[\d.]+)?\s/.test(at)) return 'neutral'
  return null
}

/** A recipe's colour classes (fill, ink, edge), which the label shapes replace. At-rest only. */
const RECIPE_COLOUR =
  /^(?:bg-\S+|inset-ring\S*|ring(?:-\d)?|ring-(?!offset)\S+|border|border-(?:edge|neutral|ok|warn|danger|info|accent|brand|st-|fg|sev-)\S*|text-(?:fg|ok|warn|danger|info|accent|brand|st-|sev-|lime|rose)\S*)$/

/** Drop a recipe's colour classes from a `className`, keeping layout (shrink-0, font-mono, …). */
export function stripRecipeColours(cls: string): string {
  return cls
    .split(/\s+/)
    .filter((c) => c && !RECIPE_COLOUR.test(c))
    .join(' ')
}

/** The six Badge variants (ADR 0076). Legacy `tone` keys map onto them. */
export type BadgeVariant = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'score'

const VARIANT_TONE: Record<Exclude<BadgeVariant, 'score'>, ChipToneKey> = {
  neutral: 'neutral',
  info: 'info',
  success: 'ok',
  warning: 'warn',
  danger: 'danger',
}

/** The tone a variant draws its dot from. */
export function badgeVariantTone(variant: Exclude<BadgeVariant, 'score'>): ChipToneKey {
  return VARIANT_TONE[variant]
}

/** True when a tone draws a dot label; neutral and brand draw an outlined tag. */
export function isDotTone(tone: ChipToneKey): boolean {
  return tone !== 'neutral' && tone !== 'brand'
}

/**
 * Soft selected / pressed chip on a plain surface (trigger pickers, filter
 * toggles). Selection is the violet accent (DESIGN-SYSTEM "Red means a
 * failure"). The recipe owns its single border.
 */
export const SELECTED_TONE =
  'bg-accent-muted text-accent-foreground border border-accent-edge'

/** Idle companion for SELECTED_TONE on the same control set. */
export const SELECTED_TONE_IDLE =
  'border-edge-subtle bg-surface-raised text-fg-muted hover:text-fg'

/** Links on plain (non-tinted) surfaces — accent hue, AA on surface bg. */
export const LINK_ACCENT =
  'text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity'

/**
 * Pull-request lifecycle chips, GitHub's convention: open green, merged
 * violet (the accent hue), closed red, draft grey. One map, so a PR state
 * reads the same on every page. Job and release status lists, where
 * "merged" just means done, keep their own ok tone.
 */
export const PR_STATE_TONE_KEY = {
  draft: 'neutral',
  open: 'ok',
  merged: 'accent',
  closed: 'danger',
} as const satisfies Record<string, ChipToneKey>

/** The tone of a PR state for `<Badge tone>`; neutral for a state GitHub doesn't define. */
export function prStateTone(state: string | null | undefined): ChipToneKey {
  return (state ? PR_STATE_TONE_KEY[state as keyof typeof PR_STATE_TONE_KEY] : undefined) ?? 'neutral'
}

/** Chip classes for a PR state; undefined for a state GitHub doesn't define, so callers keep their own fallback. */
export function prStateChipTone(state: string | null | undefined): string | undefined {
  const key = state ? PR_STATE_TONE_KEY[state as keyof typeof PR_STATE_TONE_KEY] : undefined
  return key ? CHIP_TONE[key] : undefined
}

/** Map IA severity labels to the canonical CHIP_TONE entry (consolidates ad-hoc pill classes). */
export type StatusSeverity = 'ok' | 'warn' | 'danger' | 'neutral' | 'info'

export function statusChipTone(severity: StatusSeverity): string {
  return CHIP_TONE[severity] ?? CHIP_TONE.neutral
}

/**
 * Canonical run / job / lifecycle status → chip tone.
 *
 * Single source of truth for every status pill in the console (QA runs,
 * releases, experiments, compliance evidence, DSARs, storage health, support
 * tickets, feature tickets…). Pages must consume this instead of declaring
 * their own `Record<Status, string>` maps — that's how we ended up with
 * AA-failing `text-ok`-on-`bg-ok/10` chips in four different hues.
 */
const RUN_STATUS_SEVERITY: Record<string, StatusSeverity> = {
  // success family
  passed: 'ok', pass: 'ok', completed: 'ok', resolved: 'ok', published: 'ok',
  healthy: 'ok', done: 'ok', merged: 'ok', verified: 'ok', active: 'ok',
  connected: 'ok', success: 'ok', succeeded: 'ok', validated: 'ok',
  promoted: 'ok', classified: 'ok', fixed: 'ok',
  // GitHub PR lifecycle aliases (FixGitGraph) — open is healthy/green
  pr_open: 'ok', pr_merged: 'ok', pr_closed: 'neutral', pr_draft: 'warn',
  // failure family
  failed: 'danger', fail: 'danger', error: 'danger', failing: 'danger',
  rejected: 'danger', dead_letter: 'danger', critical: 'danger', blocked: 'danger',
  // attention family
  timeout: 'warn', degraded: 'warn', warn: 'warn', pending: 'warn',
  draft: 'warn', open: 'warn', high: 'warn', stale: 'warn', new: 'warn',
  // in-flight / informational family
  running: 'info', in_progress: 'info', queued: 'info', info: 'info',
  validating: 'info', deploying: 'info', syncing: 'info',
  exporting: 'info', exported: 'info', trained: 'info', fixing: 'info',
  // neutral / terminal-quiet family
  skipped: 'neutral', closed: 'neutral', cancelled: 'neutral', stopped: 'neutral',
  disabled: 'neutral', unknown: 'neutral', archived: 'neutral', optional: 'neutral',
  aborted: 'neutral', dismissed: 'neutral',
}

/** The tone of a run / job / lifecycle status for `<Badge tone>`. */
export function runStatusTone(status: string | null | undefined): StatusSeverity {
  return (status ? RUN_STATUS_SEVERITY[status] : undefined) ?? 'neutral'
}

export function runStatusChipTone(status: string | null | undefined): string {
  if (!status) return CHIP_TONE.neutral
  return statusChipTone(RUN_STATUS_SEVERITY[status] ?? 'neutral')
}

/**
 * Surface severity tokens for hero / insight cards (ring + muted bg + fg + dot).
 * Consolidates ad-hoc SEVERITY_STYLE / insightTone maps — prefer this helper.
 */
export type SurfaceSeverity = 'ok' | 'info' | 'warn' | 'crit' | 'danger' | 'neutral'

export const SEVERITY_SURFACE: Record<
  SurfaceSeverity,
  { ring: string; bg: string; text: string; dot: string }
> = {
  ok: { ring: 'border-ok-edge', bg: 'bg-ok-muted', text: 'text-ok-foreground', dot: 'bg-ok' },
  info: { ring: 'border-info-edge', bg: 'bg-info-muted', text: 'text-info-foreground', dot: 'bg-info' },
  warn: { ring: 'border-warn-edge', bg: 'bg-warn-muted', text: 'text-warn-foreground', dot: 'bg-warn' },
  crit: { ring: 'border-danger-edge', bg: 'bg-danger-muted', text: 'text-danger-foreground', dot: 'bg-danger' },
  danger: { ring: 'border-danger-edge', bg: 'bg-danger-muted', text: 'text-danger-foreground', dot: 'bg-danger' },
  neutral: {
    ring: 'border-neutral-edge',
    bg: 'bg-surface-raised',
    text: 'text-fg',
    dot: 'bg-fg-muted',
  },
}

/**
 * Bug severity as a chip tone and a shape (WCAG 1.4.1: never colour alone).
 * The same hues as the intent-coloured actions: Crit = Fix red, High =
 * Triage amber (lib/actionIntent.ts). Rendered by `SeverityPill`.
 */
const SEVERITY_TONE = {
  critical: { tone: 'danger', glyph: '▲', label: 'Critical', short: 'Crit' },
  high: { tone: 'warn', glyph: '◆', label: 'High', short: 'High' },
  medium: { tone: 'medium', glyph: '●', label: 'Medium', short: 'Med' },
  low: { tone: 'ok', glyph: '○', label: 'Low', short: 'Low' },
  unscored: { tone: 'neutral', glyph: '·', label: 'Not scored', short: '—' },
} as const satisfies Record<string, { tone: ChipToneKey; glyph: string; label: string; short: string }>

type SeverityToneKey = keyof typeof SEVERITY_TONE

export function severityTone(severity: string | null | undefined): (typeof SEVERITY_TONE)[SeverityToneKey] {
  return SEVERITY_TONE[(severity ?? 'unscored') as SeverityToneKey] ?? SEVERITY_TONE.unscored
}

/** Chip classes for a bug severity (critical / high / medium / low). */
export function severityChipTone(severity: string | null | undefined): string {
  return CHIP_TONE[severityTone(severity).tone]
}
