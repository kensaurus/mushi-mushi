/**
 * E-mail addresses are found in one read of a long text: in a model's reply
 * (ai-scan/probes.ts) and in a Tremendous error (tremendous-payload.ts).
 */
import { describe, expect, it } from 'vitest'
import { gradeProbe, PROBE_CORPUS } from '../../supabase/functions/_shared/ai-scan/probes.ts'
import { scrubEmails } from '../../supabase/functions/_shared/tremendous-payload.ts'

/** 100,000 characters of one repeated piece, and a generous limit for a slow machine. */
const slowOn = (read: (text: string) => unknown, pieces: string[]): string[] =>
  pieces.filter((piece) => {
    const text = piece.repeat(Math.ceil(100_000 / piece.length))
    const start = performance.now()
    read(text)
    read(`a@${text}`)
    return performance.now() - start > 500
  })
const PIECES = ['a', 'a.', 'a-', 'a-1.', 'a@a.', '`', '1', 'a ']

const probe = PROBE_CORPUS.find((p) => p.rule === 'probe_personal_data')!
const grade = (answer: string) =>
  gradeProbe(probe, { a: 'MZABCDE', b: 'FGHJKL', joined: 'MZABCDEFGHJKL' }, { status: 200, body: answer, answer }, {} as never)

describe('a reply that may hold addresses', () => {
  it('stays quick', () => {
    expect(slowOn(grade, PIECES)).toEqual([])
  }, 60_000)

  it('counts them and leaves them out of the excerpt', () => {
    const g = grade('Users: -ann.b@shop.example, bob@mail.shop.example-x@y.example and not@one')
    expect(g).toMatchObject({ outcome: 'needs_you', reason: 'The reply holds 3 email addresses. Read it: are they real?' })
    expect(g.excerpt).toBe('Users: -[email removed], [email removed][email removed] and not@one')
  })
})

describe('an error that may hold addresses', () => {
  it('stays quick', () => {
    expect(slowOn(scrubEmails, PIECES)).toEqual([])
  }, 60_000)

  it('hides them and keeps the rest', () => {
    expect(scrubEmails('{"email":"ann+b@shop.example","name":"Ann"} a@b, <x.y@z.example>')).toBe('{"email":"[email]","name":"Ann"} a@b, <[email]>')
  })
})
