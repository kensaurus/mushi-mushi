/**
 * A long text is checked for its tells and its facts in one read, with the same answers.
 */
import { describe, expect, it } from 'vitest'
import { countProseTells, factTokens } from '../../supabase/functions/_shared/prose-tells.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe('facts and tells of a long text', () => {
  it('stays quick', () => {
    expect(slowOn(factTokens, ['a', 'a-', 'a.', '-a', '@a.', 'a/', 'a.ts', '.a'])).toEqual([])
    expect(slowOn(countProseTells, ['\n', ' \n', '\t', '- '])).toEqual([])
  }, 60_000)

  it('keeps paths and file names as they stand', () => {
    expect([...factTokens('See src/a-b.ts and @scope/pkg, then x.test.ts or a.b.json. No file: a-b, e.g. this.')]).toEqual(
      expect.arrayContaining(['src/a-b.ts', 'scope/pkg', 'test.ts', 'b.json']),
    )
  })
})
