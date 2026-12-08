/**
 * FILE: apps/admin/src/lib/fixOffer.ts
 * PURPOSE: May a bug lead with "Fix" (send it to a coding agent)?
 *
 * External review B1 (2026-11-30): on the Bugs list, machine guesses ("may
 * not respond when clicked": rage-tap and dead-click detections, often from
 * Sentry) each carried a red Fix button. Sending a guess to an agent spends a
 * fix on a bug nobody confirmed.
 *
 * ADR 0075 §4 (2026-11-30): the server owns this rule
 * (`packages/server/supabase/functions/_shared/bug-state.ts`) and returns it
 * as `bug_state.fix_offered` on the list and the bug page. ADR 0134
 * (2026-12-08): the server decides from how often fixes for the report's kind
 * shipped, never from the model's own number, which did not rank outcomes.
 *
 * This copy is only the fallback for an API response without `bug_state`.
 * The console has no outcome counts, so it leads with Fix only for a person's
 * report, never for a signal or the labelled sample, and asks to look first
 * at anything else.
 */

import { reportSourceKind } from './reportSourceKind'

/** custom_metadata.source of the labelled sample bug (server: sample-report-source.ts). */
const SAMPLE_REPORT_METADATA_SOURCE = 'mushi_sample'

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
  /** Kept for older callers; the offer never reads it (ADR 0134). */
  confidence?: number | null
  /** 'signal': a machine guess no person promoted (ADR 0075 §7). */
  lane?: string | null
  /** A Signals row filed by a project setting (ADR 0076). */
  signal_kind?: string | null
  signal_promoted_at?: string | null
}

/** A machine guess no person promoted: never offered a fix. */
function isUnpromotedSignal(r: FixOfferSource): boolean {
  if (r.signal_promoted_at) return false
  return r.lane === 'signal' || Boolean(r.signal_kind)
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
  // ADR 0075 §7: a guess has no Fix button, however sure the diagnosis.
  if (isUnpromotedSignal(r)) return false
  // The labelled sample bug: its files are not in the user's repo.
  if (r.metadata_source === SAMPLE_REPORT_METADATA_SOURCE) return false
  return reportFromPerson(r)
}

/** The bug page's row (GET /v1/admin/reports/:id), structurally. */
interface ReportPageFixOfferSource {
  source?: string | null
  proactive_trigger?: string | null
  confidence: number | null
  lane?: string | null
  signal_kind?: string | null
  signal_promoted_at?: string | null
  custom_metadata?: { [k: string]: unknown } | null
  stage2_analysis?: { [k: string]: unknown } | null
  environment?: unknown
}

/** The bug page's input to offersFix: the list's fields (confidence kept for older callers). */
export function reportPageFixOffer(report: ReportPageFixOfferSource): FixOfferSource {
  const metaSource = report.custom_metadata?.source
  const stage2Confidence = report.stage2_analysis?.confidence
  return {
    source: report.source ?? null,
    metadata_source: typeof metaSource === 'string' ? metaSource : null,
    environment: report.environment,
    proactive_trigger: report.proactive_trigger ?? null,
    confidence: report.confidence ?? (typeof stage2Confidence === 'number' ? stage2Confidence : null),
    lane: report.lane ?? null,
    signal_kind: report.signal_kind ?? null,
    signal_promoted_at: report.signal_promoted_at ?? null,
  }
}

/**
 * The one sentence a bug page shows when a machine guess does not lead with Fix. It never says
 * how sure Mushi Mushi is: a model's own number is not a probability (ADR 0133).
 */
export function machineGuessReason(): string {
  return 'No person reported this. Mushi Mushi found it on its own, so read the evidence before you send a fix.'
}
