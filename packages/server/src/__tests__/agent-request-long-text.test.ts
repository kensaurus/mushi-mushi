/**
 * What an agent asks for is found in one read, however long the answer is.
 */
import { describe, expect, it } from 'vitest'
import { askIn, requestOf, splitAgentAnswer } from '../../supabase/functions/_shared/agent-request.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe('the request in a long answer', () => {
  it('stays quick', () => {
    expect(slowOn(splitAgentAnswer, ['*', '_', ' ', '\n', 'needs '])).toEqual([])
    expect(slowOn((t) => requestOf(splitAgentAnswer(`Needs from you: ${t}`), 'x'), [' ', 'needs ', 'waits for '])).toEqual([])
    expect(slowOn(askIn, ['needs ', 'waits for ', 'requires a '])).toEqual([])
  }, 60_000)
})
