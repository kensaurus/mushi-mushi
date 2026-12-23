/**
 * A long error of a model is cleaned in one read.
 */
import { describe, expect, it } from 'vitest'
import { sanitizeLlmError } from '../../supabase/functions/_shared/llm-error-sanitize.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe('a long error of a model', () => {
  it('stays quick', () => {
    expect(slowOn((t) => sanitizeLlmError(`x api_key${t.slice(1)}`), [' ', '\n', '" ', "'"])).toEqual([])
  }, 60_000)

  it('still loses the key', () => {
    expect(sanitizeLlmError(`api_key" : "${'a1'.repeat(12)}"`)).not.toContain('a1a1')
  })
})
