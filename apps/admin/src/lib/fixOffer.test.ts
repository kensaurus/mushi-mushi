/**
 * FILE: apps/admin/src/lib/fixOffer.test.ts
 * PURPOSE: The console's fallback Fix offer, used only when the API sent no `bug_state`.
 *          Review B1 (2026-11-30): machine guesses each carried a red Fix button. ADR 0134
 *          (2026-12-08): the server decides from how often fixes for the report's kind shipped,
 *          never from the model's own number; the console has no outcome counts, so its copy
 *          leads with Fix only for a person's report and never for a signal or the sample.
 */

import { describe, expect, it } from 'vitest'
import { machineGuessReason, offersFix, reportFromPerson, reportPageFixOffer } from './fixOffer'

describe('offersFix (fallback without bug_state)', () => {
  it('a report nobody sent looks first, whatever the model said (ADR 0134)', () => {
    expect(offersFix({ source: 'sentry', confidence: 0.6 })).toBe(false)
    expect(offersFix({ source: 'sentry', confidence: 0.99 })).toBe(false)
    expect(offersFix({ source: 'site_watch', confidence: 1 })).toBe(false)
    expect(offersFix({ source: 'cloudwatch', confidence: null })).toBe(false)
  })

  it('a report a person sent leads with Fix at any confidence', () => {
    expect(offersFix({ source: 'widget', confidence: 0.4 })).toBe(true)
    expect(offersFix({ source: null, confidence: null })).toBe(true)
    expect(offersFix({ source: 'widget', proactive_trigger: 'rage_click', confidence: 0.5 })).toBe(true)
    expect(offersFix({ source: 'widget', proactive_trigger: 'shake', confidence: 0.5 })).toBe(true)
    // The owner's own "Send a test report" sample.
    expect(offersFix({ source: 'widget', metadata_source: 'admin_test_report', confidence: 0.3 })).toBe(true)
  })

  it('a signal never leads with Fix until a person promotes it, as on the server (ADR 0075 §7)', () => {
    expect(offersFix({ source: 'widget', lane: 'signal', confidence: 0.99 })).toBe(false)
    expect(offersFix({ source: 'sentry', signal_kind: 'web_vital' })).toBe(false)
    expect(offersFix({ source: 'widget', lane: 'signal', signal_promoted_at: '2026-12-08T00:00:00Z' })).toBe(true)
  })

  it('the labelled sample bug never leads with Fix: its files are not in the repo', () => {
    expect(offersFix({ source: 'api', metadata_source: 'mushi_sample', confidence: 0.99 })).toBe(false)
  })

  it('an error the SDK captured by itself is not a person', () => {
    for (const trigger of ['window-error', 'unhandled-rejection', 'captureException', 'captureMessage', 'node-uncaught']) {
      expect(reportFromPerson({ source: 'sdk', proactive_trigger: trigger })).toBe(false)
      expect(offersFix({ source: 'sdk', proactive_trigger: trigger, confidence: 0.95 })).toBe(false)
    }
  })
})

describe('reportPageFixOffer', () => {
  it('reads the test marker and the signal fields from the bug page row', () => {
    expect(
      reportPageFixOffer({ source: 'sentry', confidence: null, custom_metadata: { source: 'x' }, stage2_analysis: { confidence: 0.92 }, lane: 'signal' }),
    ).toMatchObject({ source: 'sentry', metadata_source: 'x', proactive_trigger: null, lane: 'signal', signal_kind: null })
  })
})

describe('machineGuessReason', () => {
  it('says why to read first, never how sure the model said it was (ADR 0133)', () => {
    expect(machineGuessReason()).toBe('No person reported this. Mushi Mushi found it on its own, so read the evidence before you send a fix.')
    expect(machineGuessReason()).not.toMatch(/\d/)
  })
})
