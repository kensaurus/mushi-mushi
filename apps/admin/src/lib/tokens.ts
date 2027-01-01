import { CHIP_TONE } from './chipTone'
import { CAME_BACK_WORD, DONE_STATUS_WORDS } from './doneWords'

export const SEVERITY: Record<string, string> = {
  critical: CHIP_TONE.danger,
  high: CHIP_TONE.warn,
  medium: CHIP_TONE.brand,
  low: CHIP_TONE.ok,
}

export const CATEGORY_LABELS: Record<string, string> = {
  bug: 'Bug',
  slow: 'Slow',
  visual: 'Visual',
  confusing: 'Confusing UX',
  other: 'Other',
}

/**
 * Human-readable label for a category id.
 * Falls back to title-casing the raw id for custom categories
 * not present in `CATEGORY_LABELS`.
 */
export function categoryLabel(id: string | null | undefined): string {
  if (!id) return 'Other'
  return CATEGORY_LABELS[id] ?? id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

/**
 * Color-grade a percentage into a Tailwind text tone token.
 *
 * Two directions so callers don't have to invert the input before
 * mapping — success/coverage reads greener as it grows, error/failure
 * reads redder. Thresholds use inclusive-upper boundaries (>=) for
 * "higher-better" and inclusive-lower for "lower-better" so a
 * borderline value picks the *more optimistic* bucket (25 % error is
 * still `warn`, not `danger`).
 *
 * @param value  Percentage expressed as 0–100 (so callers can skip the
 *               `* 100` dance when the UI already has a rendered %).
 * @param direction `higher-better` = success, uptime, quality score.
 *                  `lower-better` = error rate, latency %, drift.
 */
export function pctToneClass(
  value: number | null | undefined,
  direction: 'higher-better' | 'lower-better' = 'higher-better',
): string {
  if (value == null || Number.isNaN(value)) return 'text-fg-muted'
  if (direction === 'higher-better') {
    if (value >= 90) return 'text-ok-foreground'
    if (value >= 70) return 'text-warn-foreground'
    return 'text-danger-foreground'
  }
  if (value <= 1) return 'text-ok-foreground'
  if (value <= 5) return 'text-warn-foreground'
  return 'text-danger-foreground'
}

/** Parallel helper for in-flight status glow (fixes, dispatches, jobs). */
export function statusGlowClass(status: string | null | undefined): string {
  switch (status) {
    case 'failed':
    case 'error':
    case 'dead_letter':
    case 'rejected':
      return 'ring-1 ring-danger/35 shadow-danger/10'
    case 'running':
    case 'fixing':
    case 'validating':
    case 'training':
      return 'ring-1 ring-info/30 shadow-info/5 motion-safe:animate-[pulse_4s_ease-in-out_infinite]'
    case 'completed':
    case 'fixed':
    case 'promoted':
    case 'validated':
    case 'resolved':
    case 'success':
      return 'ring-1 ring-ok/25'
    case 'new':
    case 'pending':
    case 'queued':
      return 'ring-1 ring-warn/25'
    default:
      return ''
  }
}

export const STATUS_LABELS: Record<string, string> = {
  new:        'New',
  queued:     'Queued',
  classified: 'Sorted',
  fixing:     'Fixing',
  // ADR 0139: a done bug is Live below E4 and Confirmed at E4, never "Fixed".
  fixed:      DONE_STATUS_WORDS.fixed,
  verified:   DONE_STATUS_WORDS.verified,
  reopened:   CAME_BACK_WORD,
  dismissed:  'Dismissed',
  submitted:  'New',
  pending:    'New',
  triaged:    'Sorted',
  grouped:    'Sorted',
  dispatched: 'Sorted',
  resolved:   DONE_STATUS_WORDS.resolved,
  completed:  DONE_STATUS_WORDS.completed,
}

export const SEVERITY_LABELS: Record<string, string> = {
  critical: 'Critical',
  high:     'High',
  medium:   'Medium',
  low:      'Low',
}

const PIPELINE_STATUS_LABELS: Record<string, string> = {
  pending:     'Pending',
  queued:      'Queued',
  dispatched:  'Sent to an agent',
  running:     'Running',
  exporting:   'Exporting',
  exported:    'Exported',
  training:    'Training',
  trained:     'Trained',
  validating:  'Validating',
  validated:   'Validated',
  promoted:    'Promoted',
  rejected:    'Rejected',
  completed:          'Completed',
  completed_no_pr:    'Finished without a PR',
  merged:             'Merged',
  failed:             'Failed',
  error:              'Error',
  cancelled:          'Cancelled',
  dead_letter:        'Dead letter',
  skipped:                   'Skipped',
  skipped_awaiting_approval: 'Skipped (waits for approval)',
  skipped_no_context:        'Skipped (no context)',
  skipped_no_sandbox:        'Skipped (no sandbox)',
  skipped_unsupported_agent: 'Skipped (unsupported agent)',
}

export function statusLabel(s: string | null | undefined): string {
  if (!s) return 'Unset'
  return STATUS_LABELS[s] ?? s
}

export function severityLabel(s: string | null | undefined): string {
  if (!s) return 'Unset'
  return SEVERITY_LABELS[s] ?? s
}

/** A run's state in words. A state without a label reads as words too ("some_new_state" is "Some new state"), never raw. */
export function pipelineStatusLabel(s: string | null | undefined): string {
  if (!s) return '—'
  const words = s.replace(/_+/g, ' ').trim()
  return PIPELINE_STATUS_LABELS[s] ?? words.charAt(0).toUpperCase() + words.slice(1)
}

export const FILTER_OPTIONS = {
  categories: ['', 'bug', 'slow', 'visual', 'confusing', 'other'],
  severities: ['', 'critical', 'high', 'medium', 'low'],
} as const

/** WCAG-safe copy on tinted semantic banner surfaces — use *-foreground, not raw hue tokens. */
export type SemanticBannerTone = 'ok' | 'warn' | 'danger'

const SEMANTIC_BANNER_TONE: Record<SemanticBannerTone, string> = {
  ok: 'border-ok-edge bg-ok-muted text-ok-foreground', // mushi-mushi-allowlist: callers pair it with `border` (HomeSectionBody)
  warn: 'border-warn-edge bg-warn-muted text-warn-foreground', // mushi-mushi-allowlist: callers pair it with `border` (HomeSectionBody)
  danger: 'border-danger-edge bg-danger-muted text-danger-foreground', // mushi-mushi-allowlist: callers pair it with `border` (HomeSectionBody)
}

export function semanticBannerTone(tone: SemanticBannerTone): string {
  return SEMANTIC_BANNER_TONE[tone]
}


/** Primary billing upgrade CTA — `bg-brand text-brand-fg` (never `bg-fg text-bg`). */
export const BILLING_CTA_LINK_CLASS =
  'inline-flex items-center justify-center rounded-full bg-brand px-3 py-1 text-2xs font-semibold text-brand-fg shadow-sm hover:bg-brand-hover motion-safe:transition-opacity shrink-0'

export const BILLING_CTA_LINK_CLASS_MD =
  'inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-fg shadow-sm hover:bg-brand-hover motion-safe:transition-opacity'
