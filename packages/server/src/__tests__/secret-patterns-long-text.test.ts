/**
 * Both copies of the secret patterns read a long text once per word.
 */
import { describe, expect, it } from 'vitest'
import * as server from '../../supabase/functions/_shared/secret-patterns.ts'
import * as cli from '../../../cli/src/upkeep/shared/secret-patterns.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

const TOKEN = ['eyJ' + 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)].join('.')

describe.each([['server', server], ['cli', cli]])('secret patterns of the %s', (_name, { findSecrets }) => {
  it('stay quick on a long text', () => {
    expect(slowOn(findSecrets, ['eyJ', 'eyJ-', 'eyJ' + 'a'.repeat(12) + '-', 'a.', 'postgres://a:'])).toEqual([])
  }, 60_000)

  it('give the token without the text in front of it', () => {
    expect(findSecrets(`x\nid=${TOKEN}`)).toMatchObject([{ label: 'JWT', line: 2, value: TOKEN }])
    // Part of a longer word: not taken as a token of its own.
    expect(findSecrets(`id-${TOKEN}`)).toEqual([])
  })
})
