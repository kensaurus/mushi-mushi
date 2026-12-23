/**
 * A long statement gets its label in one read.
 */
import { describe, expect, it } from 'vitest'
import { queryLabel } from '../../supabase/functions/_shared/db-health.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe('the label of a long statement', () => {
  it('stays quick', () => {
    expect(slowOn(queryLabel, ['a', 'a_', '"a"', '('])).toEqual([])
  }, 60_000)
})
