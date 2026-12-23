/**
 * Both copies write a pull request from long texts in one read.
 */
import { describe, expect, it } from 'vitest'
import * as server from '../../supabase/functions/_shared/fix-agent-contract.ts'
import * as cli from '../../../cli/src/commands/fix-agent-contract.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = `a ${piece.repeat(Math.ceil(100_000 / piece.length))}!`
    const start = performance.now()
    read(text)
    return performance.now() - start > 500
  })

const TOKEN = ['eyJ' + 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)].join('.')

describe.each([['server', server], ['cli', cli]])('a pull request text on the %s', (_name, { fixPrBody, stripTaskSection }) => {
  const body = (whatBroke: string) => fixPrBody({ reportId: 'r', whatBroke, whatChanged: null, files: [], evidence: null } as never)

  it('stays quick when its parts are long', () => {
    expect(slowOn(body, ['a', 'a.', 'eyJ-', 'eyJ' + 'a'.repeat(12) + '-', '\n'])).toEqual([])
    expect(slowOn(stripTaskSection, ['\n', '\n\n#'])).toEqual([])
  }, 60_000)

  it('masks a key and a token in one word', () => {
    expect(body(`sk-abcde-${TOKEN}`)).toContain(`\n[secret].${'b'.repeat(12)}`)
    expect(body(`id-${TOKEN} ${TOKEN}`)).toContain('\nid-[secret] [secret]\n')
    expect(body('ann@one.example+bob@two.example')).toContain('\n[email][email]\n')
  })
})
