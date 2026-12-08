/**
 * FILE: packages/server/src/__tests__/experience-breakdown.test.ts
 * PURPOSE: The Experience Breakdown contract (ADR 0131): the normaliser caps untested guesses,
 *          Signals get rule-based codes, the severity hint follows breakdowns.md, and the console's
 *          label copy cannot drift from the server's.
 */
import { describe, expect, it } from 'vitest'

import {
  EB_CODES,
  EB_FAMILY,
  EB_FAMILY_LABEL,
  EB_LABEL,
  FEELING_CODES,
  REPORTER_FEELINGS,
  breakdownForSignal,
  lacksDeepLayer,
  normalizeExperience,
  severityHint,
} from '../../supabase/functions/_shared/experience-breakdown.ts'
import * as admin from '../../../../apps/admin/src/lib/experienceBreakdown.ts'

describe('normalizeExperience', () => {
  it('keeps valid fields, drops unknown values and clips text', () => {
    const { primary, secondary, experience } = normalizeExperience({
      primary: 'mis', secondary: 'mis', intent: '  save my note  ', journey_stage: 'verify',
      reversibility: 1, harmed: ['data', 'bogus', 'data'], relation: 'hermeneutic', confidence: 0.9,
      evidence: ['said Saved, reload shows nothing'],
      layer_trace: [
        { layer: 'api', hypothesis: 'returns 200 on a failed write', evidence: ['500 in logs'], predicts: 'POST body has error', test: 'force a write error', confidence: 0.8 },
        { layer: 'nowhere', hypothesis: 'ignored' },
      ],
    }, 'stage2')
    expect(primary).toBe('mis')
    expect(secondary).toBeNull()
    expect(experience.intent).toBe('save my note')
    expect(experience.harmed).toEqual(['data'])
    expect(experience.layer_trace).toHaveLength(1)
    expect(experience.layer_trace[0].confidence).toBe(0.8)
    expect(experience.confidence).toBe(0.9)
    expect(experience.source).toBe('stage2')
  })

  it('holds a hypothesis with no prediction or test at 0.3, and a breakdown with no evidence at 0.3', () => {
    const { experience } = normalizeExperience({
      primary: 'reg', confidence: 0.95,
      layer_trace: [{ layer: 'db', hypothesis: 'replica lag', confidence: 0.9 }],
    }, 'stage2')
    expect(experience.layer_trace[0].confidence).toBe(0.3)
    expect(experience.confidence).toBe(0.3)
  })

  it('accepts the eb_* field names and rejects a code that is not one', () => {
    expect(normalizeExperience({ eb_primary: 'dup', eb_secondary: 'ack' }, 'stage2')).toMatchObject({ primary: 'dup', secondary: 'ack' })
    expect(normalizeExperience({ primary: 'crash' }, 'stage2').primary).toBeNull()
    expect(normalizeExperience(null, 'stage2').primary).toBeNull()
  })
})

describe('rules', () => {
  it('asks reg, dup and wait diagnoses to look below the frontend', () => {
    expect(lacksDeepLayer('reg', [{ layer: 'fe', hypothesis: 'x', evidence: [], predicts: null, test: null, test_result: null, confidence: 0.3 }])).toBe(true)
    expect(lacksDeepLayer('reg', [{ layer: 'db', hypothesis: 'x', evidence: [], predicts: null, test: null, test_result: null, confidence: 0.3 }])).toBe(false)
    expect(lacksDeepLayer('body', [])).toBe(false)
  })

  it('codes Signals without a model', () => {
    expect(breakdownForSignal({ description: 'Rage click on #save (5 clicks)' })).toBe('ack')
    expect(breakdownForSignal({ title: 'Dead tap on Continue' })).toBe('ack')
    expect(breakdownForSignal({ signal_kind: 'web_vital', title: 'INP 2688 ms on /account' })).toBe('wait')
    expect(breakdownForSignal({ title: 'Layout shift 0.15 on /bugs' })).toBe('body')
    expect(breakdownForSignal({ title: 'Unused export in utils.ts' })).toBeNull()
  })

  it('follows the severity hint in breakdowns.md', () => {
    expect(severityHint('dup', 2, ['money'])).toBe('critical')
    expect(severityHint('mis', 1, [])).toBe('medium')
    expect(severityHint('reg', 1, [])).toBe('high')
    expect(severityHint('body', 0, [])).toBe('low')
  })

  it('maps every reporter choice to real codes', () => {
    for (const f of REPORTER_FEELINGS) for (const c of FEELING_CODES[f]) expect(EB_CODES).toContain(c)
  })
})

describe('console copy', () => {
  it('matches the server codes, families and labels exactly', () => {
    expect([...admin.EB_CODES]).toEqual([...EB_CODES])
    expect(admin.EB_FAMILY).toEqual(EB_FAMILY)
    expect(admin.EB_LABEL).toEqual(EB_LABEL)
    expect(admin.EB_FAMILY_LABEL).toEqual(EB_FAMILY_LABEL)
    expect(Object.keys(admin.REPORTER_FEELING_LABEL).sort()).toEqual([...REPORTER_FEELINGS].sort())
  })

  it('never renders an unknown code', () => {
    expect(admin.ebLabel('mis')).toBe("Numbers don't agree")
    expect(admin.ebLabel('crash')).toBeNull()
  })
})
