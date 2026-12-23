/**
 * Both copies of the log cleaner read a long line once per word.
 */
import { describe, expect, it } from 'vitest'
import * as server from '../../supabase/functions/_shared/work-telemetry.ts'
import * as cli from '../../../cli/src/worker/telemetry.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

describe.each([['server', server.maskEmail, server.cleanLogLine], ['cli', cli.maskEmail, cli.cleanLine]] as const)('a log line on the %s', (_name, maskEmail, cleanLogLine) => {
  it('stays quick when it is long', () => {
    expect(slowOn(maskEmail, ['a', 'a.', 'a-', '%a', 'a@'])).toEqual([])
    expect(slowOn(cleanLogLine, [' ', 'a.', 'https://cursor.com/', 'a@'])).toEqual([])
  }, 60_000)

  it('masks every address, also one right behind another', () => {
    expect(maskEmail('ann@one.example')).toBe('a***@o***.example')
    expect(maskEmail('%@12.co@two.example')).toBe('%@1***@t***.example')
    expect(maskEmail('_%ann@one.example-bob@two.example')).toBe('_%a***@o***.example-b***@t***.example')
  })
})
