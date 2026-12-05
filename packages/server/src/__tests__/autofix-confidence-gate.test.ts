/**
 * The dial and the low-confidence rules for fixes Mushi starts on its own
 * (ADR 0075 §5, §6; _shared/autofix-brakes.ts decideAutomaticFixGate).
 */
import { describe, expect, it } from 'vitest'
import {
  CONFIDENT_DIAGNOSIS_MIN,
  decideAutomaticFixGate,
  isFailedFixTry,
  isLowConfidenceReport,
  reportFromPerson,
} from '../../supabase/functions/_shared/autofix-brakes.ts'

const personReport = { source: null, proactive_trigger: null, confidence: 0.4 }
const rageTapGuess = { source: 'sentry', proactive_trigger: null, confidence: 0.55 }
const confidentCheck = { source: 'code_audit', confidence: 0.92 }

describe('isLowConfidenceReport (mirrors apps/admin/src/lib/fixOffer.ts)', () => {
  it('uses the console number', () => {
    expect(CONFIDENT_DIAGNOSIS_MIN).toBe(0.8)
  })

  it('a person-sent report is never low confidence, whatever the score', () => {
    expect(reportFromPerson(personReport)).toBe(true)
    expect(isLowConfidenceReport(personReport)).toBe(false)
    // A rage-click prompt opens the widget; the person still sends it.
    expect(isLowConfidenceReport({ proactive_trigger: 'rage-click', confidence: 0.1 })).toBe(false)
    // The owner's own test sample.
    expect(isLowConfidenceReport({ source: 'sentry', custom_metadata: { source: 'admin_test_report' }, confidence: 0 })).toBe(false)
  })

  it('a machine guess under the bar is low confidence', () => {
    expect(isLowConfidenceReport(rageTapGuess)).toBe(true)
    expect(isLowConfidenceReport({ proactive_trigger: 'window-error', confidence: 0.79 })).toBe(true)
    expect(isLowConfidenceReport({ proactive_trigger: 'node-uncaught', confidence: 0.5 })).toBe(true)
    // No score at all is not "sure".
    expect(isLowConfidenceReport({ source: 'site_watch', confidence: null })).toBe(true)
  })

  // 2026-12-01: an older audit loop filed findings through the widget (metadata 'audit-loop-…',
  // platform 'audit'). They read as a person's report, so "confident" mode would fix them unasked.
  it('an audit-loop finding filed through the widget is a machine finding, not a person', () => {
    expect(isLowConfidenceReport({ source: 'widget', custom_metadata: { source: 'audit-loop-2026-10-26' }, confidence: 0.5 })).toBe(true)
    expect(isLowConfidenceReport({ source: 'widget', platform: 'audit', confidence: 0.5 })).toBe(true)
    expect(isLowConfidenceReport({ source: 'widget', platform: 'web', confidence: 0.1 })).toBe(false)
  })

  it('a machine finding at or over the bar is confident; Stage 2 fills an empty column', () => {
    expect(isLowConfidenceReport(confidentCheck)).toBe(false)
    expect(isLowConfidenceReport({ source: 'sentry', confidence: 0.8 })).toBe(false)
    expect(isLowConfidenceReport({ source: 'sentry', confidence: null, stage2_analysis: { confidence: 0.9 } })).toBe(false)
  })
})

describe('isFailedFixTry', () => {
  it('counts a run that failed with a category, and a PR a person closed', () => {
    expect(isFailedFixTry({ status: 'failed', failure_category: 'validation_rejected', error: 'review_failed: …' })).toBe(true)
    expect(isFailedFixTry({ status: 'failed', failure_category: 'needs_human' })).toBe(true)
    expect(isFailedFixTry({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'closed' })).toBe(true)
    // Its own PR closed, its change shipped inside a batch PR (2026-12-05): not a failed try.
    expect(isFailedFixTry({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'closed', shipped_at: '2026-12-04T08:11:59Z' })).toBe(false)
  })

  it('does not count a budget skip, a busy provider, an out-of-usage key, or a merged PR', () => {
    // The budget skip writes status failed with no category.
    expect(isFailedFixTry({ status: 'failed', failure_category: null, error: 'Daily auto-fix dispatch quota reached (5/5).' })).toBe(false)
    expect(isFailedFixTry({ status: 'failed', failure_category: 'llm_rate_limit' })).toBe(false)
    expect(isFailedFixTry({ status: 'failed', failure_category: 'cursor_api_error', error: "Cursor: You're out of usage" })).toBe(false)
    expect(isFailedFixTry({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'closed', merged_at: '2026-11-01' })).toBe(false)
    expect(isFailedFixTry({ status: 'running' })).toBe(false)
  })
})

describe('decideAutomaticFixGate', () => {
  it('Diagnose only and "when I ask" never start a fix on their own', () => {
    for (const mode of ['diagnose_only', 'on_request'] as const) {
      expect(decideAutomaticFixGate({ mode, report: personReport, attempts: [] })).toMatchObject({ allowed: false, brake: 'autonomy' })
    }
  })

  it('"confident" starts on a person report and a confident finding', () => {
    expect(decideAutomaticFixGate({ mode: 'confident', report: personReport, attempts: [] })).toEqual({ allowed: true })
    expect(decideAutomaticFixGate({ mode: 'confident', report: confidentCheck, attempts: [] })).toEqual({ allowed: true })
  })

  it('"confident" does not start on a machine guess', () => {
    const v = decideAutomaticFixGate({ mode: 'confident', report: rageTapGuess, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'low_confidence' })
    if (!v.allowed) expect(v.reason).toMatch(/55% sure/)
  })

  it('after one failed try on a machine guess it stops and asks a person', () => {
    const failed = [{ status: 'failed', failure_category: 'no_relevant_code' }]
    const v = decideAutomaticFixGate({ mode: 'confident', report: rageTapGuess, attempts: failed })
    expect(v).toMatchObject({ allowed: false, brake: 'needs_you' })
    if (!v.allowed) expect(v.reason).toMatch(/^Needs you:/)
  })

  it('a security finding a person set for later is not fixed on its own before its day (ADR 0095)', () => {
    const later = { source: 'security_check', confidence: 1, custom_metadata: { security_check: { later: { until: '2027-01-15', reason: 'after adoption' } } } }
    const v = decideAutomaticFixGate({ mode: 'confident', report: later, attempts: [], now: new Date('2027-01-14T23:00:00Z') })
    expect(v).toMatchObject({ allowed: false, brake: 'autonomy' })
    if (!v.allowed) expect(v.reason).toContain('until 2027-01-15')
    expect(decideAutomaticFixGate({ mode: 'confident', report: later, attempts: [], now: new Date('2027-01-15T00:00:00Z') })).toEqual({ allowed: true })
  })

  it("a 'made outside your migrations' finding is never fixed on its own: keep or remove is the person's call (ADR 0095)", () => {
    const drift = { source: 'security_check', confidence: 1, custom_metadata: { security_check: { person_only: true } } }
    const v = decideAutomaticFixGate({ mode: 'confident', report: drift, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'autonomy' })
    if (!v.allowed) expect(v.reason).toContain('Choose on Security, then Fix it')
    // Even after a choice: the person starts that fix.
    const chosen = { ...drift, custom_metadata: { security_check: { person_only: true, remove: { objects: ['public.execute_sql'] } } } }
    expect(decideAutomaticFixGate({ mode: 'confident', report: chosen, attempts: [] }).allowed).toBe(false)
  })

  it('a failed try on a confident bug does not stop the retry (the other brakes still apply)', () => {
    const failed = [{ status: 'failed', failure_category: 'no_relevant_code' }]
    expect(decideAutomaticFixGate({ mode: 'confident', report: personReport, attempts: failed })).toEqual({ allowed: true })
  })
})
