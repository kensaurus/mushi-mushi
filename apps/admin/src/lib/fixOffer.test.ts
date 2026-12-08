/**
 * FILE: apps/admin/src/lib/fixOffer.test.ts
 * PURPOSE: Review B1 (2026-11-30): machine guesses (Sentry rage-tap and
 *          dead-click detections at 40–76%) each carried a red Fix button.
 *          Fix leads only for a person's report or a sure diagnosis.
 */

import { describe, expect, it } from 'vitest'
import { FIX_OFFER_MIN_CONFIDENCE, machineGuessReason, offersFix, reportFromPerson, reportPageFixOffer } from './fixOffer'

describe('offersFix', () => {
  it('a machine guess under the threshold does not lead with Fix', () => {
    expect(offersFix({ source: 'sentry', confidence: 0.6 })).toBe(false)
    expect(offersFix({ source: 'site_watch', confidence: 0.76 })).toBe(false)
    expect(offersFix({ source: 'cloudwatch', confidence: 0.4 })).toBe(false)
  })

  it('a sure machine diagnosis leads with Fix, from the threshold up', () => {
    expect(FIX_OFFER_MIN_CONFIDENCE).toBe(0.8)
    expect(offersFix({ source: 'sentry', confidence: 0.9 })).toBe(true)
    expect(offersFix({ source: 'sentry', confidence: 0.8 })).toBe(true)
    expect(offersFix({ source: 'sentry', confidence: 0.79 })).toBe(false)
  })

  it('an unknown confidence is not "sure"', () => {
    expect(offersFix({ source: 'sentry', confidence: null })).toBe(false)
    expect(offersFix({ source: 'sentry' })).toBe(false)
    expect(offersFix({ source: 'sentry', confidence: Number.NaN })).toBe(false)
  })

  it('a report a person sent leads with Fix at any confidence', () => {
    expect(offersFix({ source: 'widget', confidence: 0.4 })).toBe(true)
    expect(offersFix({ source: null, confidence: null })).toBe(true)
    expect(offersFix({ source: 'widget', proactive_trigger: 'rage_click', confidence: 0.5 })).toBe(true)
    expect(offersFix({ source: 'widget', proactive_trigger: 'shake', confidence: 0.5 })).toBe(true)
    // The owner's own "Send a test report" sample.
    expect(offersFix({ source: 'widget', metadata_source: 'admin_test_report', confidence: 0.3 })).toBe(true)
  })

  it('an error the SDK captured by itself is not a person', () => {
    for (const trigger of ['window-error', 'unhandled-rejection', 'captureException', 'captureMessage', 'node-uncaught']) {
      expect(reportFromPerson({ source: 'sdk', proactive_trigger: trigger })).toBe(false)
      expect(offersFix({ source: 'sdk', proactive_trigger: trigger, confidence: 0.7 })).toBe(false)
      expect(offersFix({ source: 'sdk', proactive_trigger: trigger, confidence: 0.85 })).toBe(true)
    }
  })
})

describe('reportPageFixOffer', () => {
  it('reads the test marker from custom_metadata and falls back to Stage 2 confidence', () => {
    expect(
      reportPageFixOffer({ source: 'sentry', confidence: null, custom_metadata: { source: 'x' }, stage2_analysis: { confidence: 0.92 } }),
    ).toEqual({ source: 'sentry', metadata_source: 'x', proactive_trigger: null, confidence: 0.92 })
    expect(reportPageFixOffer({ confidence: 0.5, stage2_analysis: { confidence: 0.92 } }).confidence).toBe(0.5)
  })
})

describe('machineGuessReason', () => {
  it('says why to read first, never how sure the model said it was (ADR 0133)', () => {
    expect(machineGuessReason()).toBe('No person reported this. Mushi Mushi found it on its own, so read the evidence before you send a fix.')
    expect(machineGuessReason()).not.toMatch(/\d/)
  })
})
