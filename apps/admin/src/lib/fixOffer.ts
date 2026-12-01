/**
 * FILE: apps/admin/src/lib/fixOffer.ts
 * PURPOSE: May a bug lead with "Fix" (send it to a coding agent)?
 *
 * External review B1 (2026-11-30): on the Bugs list, machine guesses ("may
 * not respond when clicked": rage-tap and dead-click detections, often from
 * Sentry, marked "Low confidence" at 40–76%) each carried a red Fix button.
 * Sending a guess to an agent spends a fix on a bug nobody confirmed.
 *
 * The rule: Fix leads when a person sent the report (the widget, the SDK, a
 * manual report, or the owner's own test: the same "someone is behind it"
 * answer as reportHasReporter), or when Mushi Mushi is at least
 * FIX_OFFER_MIN_CONFIDENCE sure. Anything else offers the look-at-it path
 * (open the report, read the evidence) first.
 *
 * ADR 0075 §4 (2026-11-30): the server owns this rule now
 * (`packages/server/supabase/functions/_shared/bug-state.ts`) and returns it
 * as `bug_state.fix_offered` on the list and the bug page. This copy is only
 * the fallback for an API response without `bug_state`; keep the two in step.
 */

import { reportSourceKind } from './reportSourceKind'

/**
 * At or above this, a report no person sent may still lead with Fix. The Bugs
 * list's "Low confidence" chip shows below the same number
 * (components/reports/reportMetricViz.ts), so the chip and the button never
 * disagree.
 */
export const FIX_OFFER_MIN_CONFIDENCE = 0.8

/** SDK triggers that file a report on their own, with nobody writing it. */
const AUTO_CAPTURE_TRIGGERS: ReadonlySet<string> = new Set([
  'window-error',
  'unhandled-rejection',
  'captureException',
  'captureMessage',
])

function isAutoCapture(trigger: string | null | undefined): boolean {
  if (!trigger) return false
  return AUTO_CAPTURE_TRIGGERS.has(trigger) || trigger.startsWith('node-')
}

interface FixOfferSource {
  source?: string | null
  /** custom_metadata.source ('admin_test_report' marks a test sample). */
  metadata_source?: string | null
  /** The row's environment: platform 'audit' marks an older code-audit finding. */
  environment?: unknown
  proactive_trigger?: string | null
  confidence?: number | null
}

/**
 * A person wrote this report. A prompt such as a rage-click or shake opens the
 * widget, and the person still sends it, so it counts; an error the SDK
 * captured by itself does not.
 * @internal Exported for unit tests only.
 */
export function reportFromPerson(r: FixOfferSource): boolean {
  const kind = reportSourceKind(r)
  if (kind !== 'user' && kind !== 'test') return false
  return !isAutoCapture(r.proactive_trigger)
}

/** True when the report may lead with Fix; false means "look at it first". */
export function offersFix(r: FixOfferSource): boolean {
  if (reportFromPerson(r)) return true
  const c = r.confidence
  return typeof c === 'number' && !Number.isNaN(c) && c >= FIX_OFFER_MIN_CONFIDENCE
}

/** The bug page's row (GET /v1/admin/reports/:id), structurally. */
interface ReportPageFixOfferSource {
  source?: string | null
  proactive_trigger?: string | null
  confidence: number | null
  custom_metadata?: { [k: string]: unknown } | null
  stage2_analysis?: { [k: string]: unknown } | null
  environment?: unknown
}

/** The bug page's input to offersFix: the list's fields, with Stage 2's confidence when the column is empty. */
export function reportPageFixOffer(report: ReportPageFixOfferSource): FixOfferSource {
  const metaSource = report.custom_metadata?.source
  const stage2Confidence = report.stage2_analysis?.confidence
  return {
    source: report.source ?? null,
    metadata_source: typeof metaSource === 'string' ? metaSource : null,
    environment: report.environment,
    proactive_trigger: report.proactive_trigger ?? null,
    confidence: report.confidence ?? (typeof stage2Confidence === 'number' ? stage2Confidence : null),
  }
}

/** The one sentence a bug page shows when a machine guess does not lead with Fix. */
export function machineGuessReason(confidence: number | null | undefined): string {
  const pct = typeof confidence === 'number' && !Number.isNaN(confidence) ? Math.round(confidence * 100) : null
  return pct == null
    ? 'No person reported this. Mushi Mushi found it on its own, so read the evidence before you send a fix.'
    : `No person reported this, and Mushi Mushi is only ${pct}% sure. Read the evidence before you send a fix.`
}
