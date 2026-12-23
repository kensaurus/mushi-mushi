/**
 * The reason an agent gave is found in one read, however long the answer is.
 */
import { describe, expect, it } from 'vitest'
import { agentReasonHead } from '../../supabase/functions/_shared/bug-state.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe('the reason in a long answer', () => {
  it('stays quick', () => {
    expect(slowOn(agentReasonHead, ['`', '\n', '\n ', '**a', ' _a', ' *a'])).toEqual([])
  }, 60_000)
})
