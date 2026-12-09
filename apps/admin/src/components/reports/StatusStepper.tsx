/**
 * FILE: apps/admin/src/components/reports/StatusStepper.tsx
 * PURPOSE: 4-segment stepper that shows where a report is in its lifecycle —
 *          new → classified → fixing → fixed. Replaces the single status pill,
 *          which conveyed *state* but never *progression*.
 *
 *          Same primitive ships in both the Reports table row and the Report
 *          detail header so triagers see the loop in the same shape everywhere.
 *
 *          Pattern: a 4-segment stepper, the active one tinted by severity tone,
 *          completed segments tinted ok-muted, future segments edge-subtle —
 *          mirroring the affordance Linear uses for workflow state and GitHub
 *          uses for PR status (Open → Review → Merged).
 *
 *          The bar row is one `role="img"` named with the current step
 *          (`Status: Fixing, step 3 of 4`). Segments are `aria-hidden`, and
 *          so are the sighted captions (the step's word, or the full step
 *          names): they repeat that name. The captions say the word
 *          ("Fixing"), never a bare "3/4", which needed a legend (console
 *          journeys 2026-10-27). A screen reader hears it
 *          once. A bare span is generic, and axe `aria-prohibited-attr`
 *          rejects `aria-label` on that role (reports table Status column).
 *          Tooltips still show each step. Their triggers are plain spans,
 *          not focusable controls, inside the image.
 */

import { Tooltip } from '../ui'
import { SEVERITY_TRAFFIC } from '../../lib/severityTraffic'
import { STATUS_INK, StatusMark } from '../signal/StatusMark'
import { reportRunStatus } from './reportRunStatus'
import { CONFIRMED_WORD, DONE_STATUS_WORDS } from '../../lib/doneWords'

/** Canonical stage order. `dismissed` is a terminal off-loop state and
 *  rendered as a single muted bar instead of a stepper. */
const STATUS_STEPS = ['new', 'classified', 'fixing', 'fixed'] as const
type StatusStep = (typeof STATUS_STEPS)[number]

const STEP_LABELS: Record<StatusStep, string> = {
  new: 'Received',
  classified: 'Classified',
  fixing: 'Fixing',
  // ADR 0139: never "Fixed" below E4. The last step is Live; a verified report reads Confirmed.
  fixed: DONE_STATUS_WORDS.fixed,
}

/** The step most open reports rest on; the table row prints it muted. */
const CLASSIFIED_IDX = STATUS_STEPS.indexOf('classified')

/** Map every report.status value into a step index (0..3). Anything we don't
 *  know about defaults to 0 so the stepper still renders gracefully. */
const STATUS_TO_INDEX: Record<string, number> = {
  new: 0,
  pending: 0,
  submitted: 0,
  queued: 0,
  classified: 1,
  triaged: 1,
  grouped: 1,
  dispatched: 1,
  fixing: 2,
  fixed: 3,
  resolved: 3,
  completed: 3,
  verified: 3,
}

interface StatusStepperProps {
  status: string
  /** Optional severity to tint the active segment. Critical/high get warm
   *  tones to nudge attention; medium/low stay cool. */
  severity?: string | null
  /** Optional per-stage timestamps for hover tooltips. Pass undefined for
   *  any stage we don't have an exact landing time for. */
  timestamps?: Partial<Record<StatusStep, string | null>>
  className?: string
  /** Compact = label + bars. `table` = word above the bars + "n of 4" (dense triage row). */
  size?: 'compact' | 'full' | 'table'
}

export function StatusStepper({
  status,
  severity,
  timestamps,
  className = '',
  size = 'compact',
}: StatusStepperProps) {
  if (status === 'dismissed') {
    // Full size and the table row print the word, so the bar stays
    // decorative. In the table a bare ⊘ with no word was unreadable
    // (fresh-eyes sweep 2026-11-18).
    const showCaption = size === 'full' || size === 'table'
    return (
      <div className={`flex items-center gap-1 ${className}`}>
        <span
          role={showCaption ? undefined : 'img'}
          aria-hidden={showCaption ? true : undefined}
          aria-label={showCaption ? undefined : 'Dismissed'}
          className="h-1 w-full rounded-full bg-surface-overlay"
        />
        {showCaption ? (
          <span className="ml-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-2xs text-fg-faint" data-testid="status-stepper-word">
            <StatusMark status="cancelled" size={10} />
            Dismissed
          </span>
        ) : (
          <StatusMark status="cancelled" size={10} />
        )}
      </div>
    )
  }

  const activeIdx = STATUS_TO_INDEX[status] ?? 0
  const activeTone = severity
    ? (SEVERITY_TRAFFIC[severity as keyof typeof SEVERITY_TRAFFIC]?.bg ?? 'bg-brand')
    : 'bg-brand'

  const activeLabel = status === 'verified' ? CONFIRMED_WORD : STEP_LABELS[STATUS_STEPS[activeIdx]]
  const isTable = size === 'table'
  const barHeight = size === 'full' ? 'h-2.5' : isTable ? 'h-2' : 'h-1.5'
  // The tooltip names every step, so "2 of 4" is never a count of unknown things.
  const tableSummary = `${activeLabel} · step ${activeIdx + 1} of 4: ${STATUS_STEPS.map((s) => STEP_LABELS[s]).join(' → ')}`
  const nextStep = STATUS_STEPS[activeIdx + 1]
  // The row says what comes next, not "2 of 4" (scorecard 2026-12-02: the count was never explained).
  const stepCaption = nextStep ? `next: ${STEP_LABELS[nextStep]}` : 'done'
  // The step's word carries the status mark: fixing pulses, fixed is ✓, reopened ✕.
  const runStatus = reportRunStatus(status)

  const barRow = (
    <div
      className="flex w-full max-w-full min-w-0 items-center gap-px"
      role="img"
      aria-label={`Status: ${activeLabel}, step ${activeIdx + 1} of 4`}
    >
      {STATUS_STEPS.map((step, i) => {
        const completed = i < activeIdx
        const active = i === activeIdx
        const tint = active
          ? activeTone
          : completed
            ? 'bg-ok'
            : 'bg-fg-faint/20'
        const ts = timestamps?.[step]
        const tooltipBase = STEP_LABELS[step]
        const tooltip = ts ? `${tooltipBase} · ${new Date(ts).toLocaleString()}` : tooltipBase
        const activeRing = active ? 'ring-1 ring-inset ring-fg/15' : ''
        // Tooltip renders its own `inline-flex` span around the child, and
        // THAT span is the flex item here. Without `flex-1` on it the
        // segment's own `flex-1` grew inside an empty wrapper and every bar
        // rendered 0 px wide (2026-10-04 console audit).
        return (
          <Tooltip key={step} portal content={tooltip} className="flex-1 min-w-0">
            <span
              aria-hidden="true"
              className={`${barHeight} w-full rounded-hairline motion-safe:transition-opacity ${tint} ${activeRing}`}
            />
          </Tooltip>
        )
      })}
    </div>
  )

  if (isTable) {
    // The word above the bar, the next step beside it: "Classified" then
    // "▬▬▭▭ next: Fixing". A bare bar on the resting Classified step needed a
    // legend (console UX pass 2026-11-22). That step stays muted, so the
    // ~900 open rows that rest there do not shout (round-3 sweep 2026-11-19);
    // the other steps carry their status ink and mark.
    const resting = activeIdx === CLASSIFIED_IDX
    return (
      <div className={`flex w-full min-w-0 flex-col gap-1 ${className}`}>
        <span
          aria-hidden="true"
          className={`inline-flex min-w-0 items-center gap-1 truncate text-2xs leading-none ${resting ? 'font-medium text-fg-muted' : `font-semibold ${STATUS_INK[runStatus]}`}`}
          title={tableSummary}
          data-testid="status-stepper-word"
        >
          <StatusMark status={runStatus} size={10} />
          {activeLabel}
        </span>
        <div className="flex w-full min-w-0 items-center gap-1">
          <Tooltip portal content={tableSummary} className="flex-1 min-w-0">
            {barRow}
          </Tooltip>
          <span
            aria-hidden="true"
            className="shrink-0 whitespace-nowrap text-3xs leading-none tabular-nums text-fg-muted"
            data-testid="status-stepper-step"
          >
            {stepCaption}
          </span>
        </div>
      </div>
    )
  }

  return (
    <div
      className={`flex items-stretch w-full min-w-0 flex-col gap-1 ${className}`}
    >
      {size === 'compact' && (
        <span aria-hidden="true" className={`inline-flex items-center gap-1 text-2xs leading-none font-semibold ${STATUS_INK[runStatus]}`}>
          <StatusMark status={runStatus} size={10} />
          {activeLabel}
        </span>
      )}
      {barRow}
      {size === 'full' && (
        <div aria-hidden="true" className="flex items-center justify-between text-2xs text-fg-faint w-full">
          {STATUS_STEPS.map((step, i) => (
            <span
              key={step}
              className={i === activeIdx ? 'text-fg font-medium' : ''}
            >
              {STEP_LABELS[step]}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
