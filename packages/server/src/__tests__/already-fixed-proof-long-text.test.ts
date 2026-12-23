/**
 * Both copies find the files a long report names in one read.
 */
import { describe, expect, it } from 'vitest'
import * as server from '../../supabase/functions/_shared/already-fixed-proof.ts'
import * as cli from '../../../cli/src/commands/already-fixed-proof.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe.each([['server', server], ['cli', cli]])('files a long report names, on the %s', (_name, { filesNamedByReport }) => {
  it('stays quick', () => {
    expect(slowOn((description) => filesNamedByReport({ description }), ['a', 'a-', 'a.', '-a', 'a/'])).toEqual([])
  }, 60_000)

  it('drops the scheme and keeps the path', () => {
    expect(filesNamedByReport({ description: 'at webpack:///./src/a.ts and 1-file:///src/b.ts' })).toEqual(['src/a.ts', 'src/b.ts'])
  })
})
