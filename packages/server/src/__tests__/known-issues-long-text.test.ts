/**
 * The search text for a known issue is made from a long message in one read.
 */
import { describe, expect, it } from 'vitest'
import { knownIssueQuery } from '../../supabase/functions/_shared/known-issues.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

const query = (message: string) => knownIssueQuery({ consoleLogs: [{ level: 'error', message }] } as never)
const imported = (description: string) => knownIssueQuery({ customMetadata: { source: 'sentry_webhook' }, description } as never)

describe('a known issue from a long message', () => {
  it('stays quick', () => {
    expect(slowOn((t) => query(`TypeError: load failed ${t}`), ['a', 'a.', '-', ' ', 'a@'])).toEqual([])
    expect(slowOn((t) => imported(`TypeError: load failed ${t}`), [' ', ' (captured by Sentry', '-'])).toEqual([])
  }, 60_000)
})
