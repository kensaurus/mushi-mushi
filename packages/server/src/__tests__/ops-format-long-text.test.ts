/**
 * A long line from a build or a report is masked and shortened in one read.
 */
import { describe, expect, it } from 'vitest'
import { cleanErrorTitle, findPii, redactPii, stripLeadingMark } from '../../supabase/functions/_shared/ops-format.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe('ops text', () => {
  it('stays quick when it is long', () => {
    expect(slowOn(redactPii, ['a', 'a.', 'a@', '1-', ' '])).toEqual([])
    expect(slowOn(findPii, ['a', 'a.', 'a@', '1-'])).toEqual([])
    expect(slowOn(stripLeadingMark, [' ', '[', '[release:', '\n'])).toEqual([])
    expect(slowOn(cleanErrorTitle, [' ', ':', '- ', '='])).toEqual([])
  }, 60_000)

  it('hides many different numbers in one read, wherever they stand', () => {
    const numbers = Array.from({ length: 15_000 }, (_, i) => `090-${1000 + Math.floor(i / 9000)}-${1000 + (i % 9000)}`)
    const start = performance.now()
    expect(redactPii(numbers.join(' '))).toBe(numbers.map(() => '[phone]').join(' '))
    expect(performance.now() - start).toBeLessThan(1000)
    expect(redactPii('call 090-1234-5678 (id-090-1234-5678x)')).toBe('call [phone] (id-[phone]x)')
  })

  it('masks an address next to another one', () => {
    expect(redactPii('ann@one.example_bob@two.example')).toBe('@one.example@two.example')
    expect(findPii('a.b.c, then ann@one.example')).toBe('email')
    expect(findPii('a.b.c @ d')).toBeNull()
  })
})
