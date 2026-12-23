/**
 * Evidence text is masked in one read per word.
 */
import { describe, expect, it } from 'vitest'
import { redactText } from '../../supabase/functions/_shared/security-proof.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

const TOKEN = ['eyJ' + 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)].join('.')

describe('evidence text', () => {
  it('stays quick when it is long', () => {
    expect(slowOn((t) => redactText(t, 1000), ['eyJ', 'eyJ-', 'eyJ' + 'a'.repeat(12) + '-', 'a.'])).toEqual([])
  }, 60_000)

  it('loses the token and keeps what stands before it', () => {
    expect(redactText(`id${TOKEN} ${TOKEN}`, 1000)).toBe('id[redacted] [redacted]')
  })
})
