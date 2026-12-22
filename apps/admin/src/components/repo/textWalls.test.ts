/**
 * Owner, 2026-12-15 ("text walls? I thought we discussed this already"): a row says why in one
 * short chip, its sentence in the tooltip, never a quoted excerpt.
 */
import { describe, expect, it } from 'vitest'
import { shortReason } from './MushiCheckLine'
import { mergeBlockerWord } from './OpenPullRequests'

const checks = (conclusion: string | null) => ({
  required: ['gate'],
  items: [{ name: 'gate', status: conclusion ? 'completed' : 'in_progress', conclusion, required: true }],
}) as never

describe('shortReason', () => {
  it('names a copy-fact hold and its file, never the quoted before/after', () => {
    const line = `Held: It changes a fact in the copy (src/i18n/photoAskCopy.ts:132): "(nothing)" → "quietHours: 'It's night where the roll is. Ask again after 9:00.'". The owner checks facts before they ship.`
    expect(shortReason(line)).toBe('Copy fact changed · photoAskCopy.ts:132')
  })
  it('keeps a short reason as it is and cuts a long unnamed one', () => {
    expect(shortReason('Mushi Mushi could not check this commit.')).toBe('Mushi Mushi could not check this commit')
    expect(shortReason(`${'x'.repeat(80)}.`).length).toBeLessThanOrEqual(42)
  })
})

describe('mergeBlockerWord', () => {
  it('says why Merge is off in one or two words, draft first', () => {
    expect(mergeBlockerWord({ checks: checks('failure'), draft: true })).toBe('Draft')
    expect(mergeBlockerWord({ checks: checks('success'), review: { state: 'hold', label: '', fixId: null, verdict: 'hold' } })).toBe('Held by review')
    expect(mergeBlockerWord({ checks: checks('failure') })).toBe('CI failing')
    expect(mergeBlockerWord({ checks: checks(null) })).toBe('CI running')
    expect(mergeBlockerWord({ checks: checks('success') })).toBeNull()
  })
})
