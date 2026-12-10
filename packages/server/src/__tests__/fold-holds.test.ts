/**
 * FILE: packages/server/src/__tests__/fold-holds.test.ts
 * PURPOSE: A fix the AI review held must not ride a batch unseen (fold-holds.ts; #1418 carried
 *          held #1414 without listing it, and nothing recorded that no person decided).
 */

import { describe, expect, it } from 'vitest'
import { carriesEveryFile, isHeldVerdict, notInBatchNumbers, repoOfPullUrl, shippedInBatchEvent } from '../../supabase/functions/_shared/fold-holds.ts'

describe('notInBatchNumbers', () => {
  it('reads "Not in this batch" lines, one or several numbers', () => {
    expect([...notInBatchNumbers('Release.\nNot in this batch: #1414')]).toEqual([1414])
    expect([...notInBatchNumbers('not in this batch #12, #13 and #14')].sort()).toEqual([12, 13, 14])
    expect([...notInBatchNumbers('#77 is not in this batch.')]).toEqual([77])
  })

  it('ignores other mentions', () => {
    expect(notInBatchNumbers('Folds #1414 into this batch.').size).toBe(0)
    expect(notInBatchNumbers(null).size).toBe(0)
  })
})

describe('carriesEveryFile', () => {
  const batch = new Set(['a.ts', 'b.ts', 'c.ts'])
  it('is true only when every member file is in the batch', () => {
    expect(carriesEveryFile(['a.ts', 'b.ts'], batch)).toBe(true)
    expect(carriesEveryFile(['a.ts', 'z.ts'], batch)).toBe(false)
  })
  it('an empty or unread list is no evidence', () => {
    expect(carriesEveryFile([], batch)).toBe(false)
    expect(carriesEveryFile(null, batch)).toBe(false)
  })
})

describe('repoOfPullUrl and isHeldVerdict', () => {
  it('reads owner/name in lower case', () => {
    expect(repoOfPullUrl('https://github.com/Kensaurus/Mushi-Mushi/pull/1414')).toBe('kensaurus/mushi-mushi')
    expect(repoOfPullUrl('https://example.test/x')).toBeNull()
  })
  it('hold and fix first are held; merge is not', () => {
    expect(isHeldVerdict('hold')).toBe(true)
    expect(isHeldVerdict('fix_first')).toBe(true)
    expect(isHeldVerdict('merge')).toBe(false)
    expect(isHeldVerdict(null)).toBe(false)
  })
})

describe('shippedInBatchEvent', () => {
  it('waits for a person and says so past a hold with no person deciding', () => {
    expect(shippedInBatchEvent(1418, 'hold', false)).toEqual({ status: 'pending', label: "Shipped in #1418 past the AI review's hold: no person decided", pastHold: 'hold' })
    expect(shippedInBatchEvent(9, 'fix_first', false).label).toBe('Shipped in #9 past the AI review\'s "fix first": no person decided')
  })
  it('is the plain ship otherwise', () => {
    expect(shippedInBatchEvent(1418, 'merge', false)).toEqual({ status: 'ok', label: 'Shipped in #1418', pastHold: null })
    expect(shippedInBatchEvent(1418, 'hold', true)).toEqual({ status: 'ok', label: 'Shipped in #1418', pastHold: null })
  })
})
