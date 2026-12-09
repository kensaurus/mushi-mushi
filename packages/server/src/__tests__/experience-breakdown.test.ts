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
  AUDIT_CATEGORY_CODE,
  breakdownForAuditFinding,
  breakdownForSignal,
  normalizeRelabels,
  lacksDeepLayer,
  normalizeExperience,
} from '../../supabase/functions/_shared/experience-breakdown.ts'
import * as admin from '../../../../apps/admin/src/lib/experienceBreakdown.ts'
import { AUDIT_CATEGORIES } from '../../supabase/functions/_shared/audit-taxonomy.ts'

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

  it('codes a code-audit finding by its fixed category, never by its words', () => {
    const audit = (category: string, rule = 'some-rule') => ({ source: 'code_audit', custom_metadata: { category, rule } })
    expect(breakdownForSignal(audit('control-does-nothing'))).toBe('ack')
    expect(breakdownForSignal(audit('loading-state', 'stuck-loading'))).toBe('wait')
    expect(breakdownForSignal(audit('wrong-number'))).toBe('mis')
    expect(breakdownForSignal(audit('stale-state', 'stale-list-after-delete'))).toBe('reg')
    expect(breakdownForSignal(audit('untranslated'))).toBe('lang')
    for (const c of ['contrast', 'overflow', 'control-hard-to-use', 'a11y-name', 'a11y-loading-silent', 'hydration-shift', 'reduced-motion']) {
      expect(breakdownForSignal(audit(c))).toBe('body')
    }
    // Mixed categories get no code: stage 2 decides after a promotion.
    for (const c of ['error-state', 'offline-state', 'date-time', 'other']) expect(breakdownForSignal(audit(c))).toBeNull()
    // A false empty while loading is void or mis, which the rule cannot tell.
    expect(breakdownForSignal(audit('loading-state', 'false-empty-list'))).toBeNull()
    // stale-state's pattern also takes "stays": only a rule named stale is reg.
    expect(breakdownForSignal(audit('stale-state', 'button-stays-disabled'))).toBeNull()
    // A wrong plural is a word form.
    expect(breakdownForSignal(audit('wrong-number', 'wrong-plural-count'))).toBe('lang')
    // The words of a finding never pick the code: a rage-click title on an audit finding with no category stays null.
    expect(breakdownForSignal({ source: 'code_audit', title: 'Rage click on #save', custom_metadata: {} })).toBeNull()
    expect(breakdownForSignal({ source: 'code_audit', title: 'Layout shift', custom_metadata: { category: 'constructor' } })).toBeNull()
    expect(breakdownForAuditFinding(null)).toBeNull()
  })

  it('has a decision for every audit category, and only real codes', () => {
    expect(Object.keys(AUDIT_CATEGORY_CODE).sort()).toEqual([...AUDIT_CATEGORIES].sort())
    for (const code of Object.values(AUDIT_CATEGORY_CODE)) if (code !== null) expect(EB_CODES).toContain(code)
  })

  it('keeps who set the replaced label on a relabel, and drops an unknown one', () => {
    const at = '2026-12-09T00:00:00.000Z'
    expect(normalizeRelabels([{ from: 'exp', to: 'mis', by: 'person', at, from_source: 'stage2' }])[0]!.from_source).toBe('stage2')
    expect(normalizeRelabels([{ from: 'exp', to: 'mis', by: 'person', at, from_source: 'bogus' }])[0]).not.toHaveProperty('from_source')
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
