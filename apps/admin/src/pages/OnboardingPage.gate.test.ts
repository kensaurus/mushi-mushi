/**
 * ADR 0128 decision 7, local walk 2026-12-07: an operator walking the starting point during ring 0
 * saw "Start tour" under the question, because the footer checked the release flag while the
 * question also shows for operators and the dev preview. Wherever the question can show, the
 * coach-mark tour is retired.
 */
import { describe, expect, it } from 'vitest'
import { startingPointGate } from './OnboardingPage'

const none = { appFlag: false, everyone: false, operator: false, preview: false }

describe('startingPointGate', () => {
  it('retires the tour wherever the question can show', () => {
    for (const k of ['appFlag', 'everyone', 'operator', 'preview'] as const) {
      expect(startingPointGate({ ...none, [k]: true })).toEqual({ asks: true, tourRetired: true })
    }
  })

  it('keeps the tour and asks nothing where the starting point does not apply', () => {
    expect(startingPointGate(none)).toEqual({ asks: false, tourRetired: false })
  })
})
