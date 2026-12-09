/**
 * FILE: packages/server/src/__tests__/person-labels.test.ts
 * PURPOSE: ADR 0138's blind labels: who is eligible, what the person reads (never an answer), and
 *          the queue order with its stored reason.
 */
import { describe, expect, it } from 'vitest'
import {
  isPersonLabelCode,
  labelEligible,
  labelExtract,
  labelQueue,
  PERSON_LABEL_CODES,
  queueReasonOf,
  stage2CodeOf,
  type LabelCandidate,
} from '../../supabase/functions/_shared/person-labels.ts'

const extract = { symptom: 'The table is below the SQL', action: 'Opened the fix', expected: 'Table first', actual: 'SQL first', eb_primary: 'exp', category: 'ui', severity: 'low' }
const row = (id: string, over: Partial<LabelCandidate> = {}, day = 1): LabelCandidate => ({
  id,
  created_at: `2026-12-0${day}T00:00:00Z`,
  eb_primary: 'exp',
  stage1_classification: extract,
  experience: { source: 'stage2', sys1: { choice: 'exp', p_top: 0.9 } },
  ...over,
})

describe('person labels (ADR 0138)', () => {
  it('codes: the 13 kinds, none, None of these, Can\'t tell', () => {
    expect(PERSON_LABEL_CODES).toHaveLength(16)
    expect(isPersonLabelCode('unlisted')).toBe(true)
    expect(isPersonLabelCode('cant_tell')).toBe(true)
    expect(isPersonLabelCode('sys1')).toBe(false)
  })

  it('Stage 2 answered: its own label, or the one a person replaced', () => {
    expect(stage2CodeOf(row('a'))).toBe('exp')
    expect(stage2CodeOf(row('b', { eb_primary: 'mis', experience: { source: 'person', relabels: [{ from: 'exp', to: 'mis', by: 'person', from_source: 'stage2' }] } }))).toBe('exp')
    expect(stage2CodeOf(row('c', { experience: { source: 'stage1' } }))).toBeNull()
  })

  it('eligible only when Jev and Stage 2 answered and there is an extract', () => {
    expect(labelEligible(row('a'))).toBe(true)
    expect(labelEligible(row('b', { experience: { source: 'stage2' } }))).toBe(false)
    expect(labelEligible(row('c', { experience: { source: 'stage1', sys1: { choice: 'exp' } } }))).toBe(false)
    expect(labelEligible(row('d', { stage1_classification: { eb_primary: 'exp' } }))).toBe(false)
  })

  it('the person reads the extract and the reporter\'s choice only: never a code, summary or category', () => {
    const shown = labelExtract(extract, 'not_expected')
    expect(shown).toEqual({ symptom: extract.symptom, action: extract.action, expected: extract.expected, actual: extract.actual, feeling: 'not_expected' })
    expect(JSON.stringify(shown)).not.toContain('eb_primary')
    expect(labelExtract({ ...extract, symptom: 'unknown' }, 'made up')?.feeling).toBeNull()
  })

  it('disagreements between Stage 1 and Stage 2 first, then newest; the person\'s own labels are skipped', () => {
    const split = row('split', { stage1_classification: { ...extract, eb_primary: 'mis' } }, 1)
    const old = row('old', {}, 2)
    const newest = row('new', {}, 3)
    const mine = row('mine', {}, 4)
    const q = labelQueue([old, newest, split, mine], new Set(['mine']))
    expect(q.map((x) => [x.row.id, x.reason])).toEqual([['split', 'split'], ['new', 'sample'], ['old', 'sample']])
    expect(queueReasonOf(newest)).toBe('sample')
  })
})
