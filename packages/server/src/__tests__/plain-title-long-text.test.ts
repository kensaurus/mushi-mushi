/**
 * A title is made from a long text in one read.
 */
import { describe, expect, it } from 'vitest'
import { plainTitle } from '../../supabase/functions/_shared/plain-title.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe('a title from a long text', () => {
  it('stays quick', () => {
    expect(slowOn((t) => plainTitle(t, 100), ['\n', '\n ', '[', '![', '[a](', ' '])).toEqual([])
  }, 60_000)

  it('drops the marks and keeps the words', () => {
    expect(plainTitle('\n\n ## Fix\n\n  - the [login](https://x.example) [form]\n > again', 100)).toBe('Fix the login [form] again')
  })
})
