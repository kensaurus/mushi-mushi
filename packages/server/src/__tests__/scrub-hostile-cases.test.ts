/**
 * Personal data that looks like a date or a time. Keeping times readable once let these through
 * (2026-12-18): the number patterns stepped aside for anything time-shaped, and a date held back
 * before the scrub broke the email or key around it. The rule: when a value could be a time or
 * personal data, it is redacted.
 *
 * The SDK and the server run the same cases. The random values are seeded, so a failure repeats.
 */
import { describe, expect, it } from 'vitest'
import { createPiiScrubber } from '../../../core/src/index'
import { scrubText } from '../../supabase/functions/_shared/scrub-url'

/** Every number pattern on, as the server runs them at ingest. */
const sdk = createPiiScrubber({ ipAddresses: true, ipv6: true })
const LAYERS = { SDK: (s: string) => sdk.scrub(s), server: scrubText }

// Put together here, so no secret scanner takes the source for a real key.
const AWS_SECRET = ['abcdefghij', '20261217', 'abcdefghijklmnopqrst'].join('/')

/** [what it is, the text, the part that must be gone] */
const HOSTILE: Array<[string, string, string]> = [
  ['an email named by a birthday', 'mail 19900101@example.com now', '19900101@'],
  ['an email named by 13 digits', 'mail 1234567890123@example.com', '1234567890123'],
  ['an email at a domain that is a date', 'mail me@19900101.com', 'me@19900101'],
  ['a 13-digit national ID that starts with 1', 'id 1103700123456 ok', '1103700123456'],
  ['a 13-digit national ID with dashes', 'id 1-1037-00123-45-6 ok', '00123-45'],
  ['a 12-digit national ID, grouped, date-shaped', 'no 2012-0101-1234 ok', '0101-1234'],
  ['a phone after an area code in brackets', 'tel (03) 2012-0101', '2012-0101'],
  ['a phone after a country code', 'tel +852 2012-0101', '2012-0101'],
  ['an AWS secret with a date in it', `aws_secret_access_key=${AWS_SECRET}`, 'abcdefghij'],
  ['a phone after a date', '2026-12-17 090-1234-5678', '1234-5678'],
  ['a phone after a clock', '12:30:45 090-1234-5678', '1234-5678'],
  ['a card after a date', '2026-12-17 4111111111111111', '4111111111111111'],
  ['a US social security number after a date', '2026-12-17 123-45-6789', '123-45-6789'],
  ['a phone right after an ISO time', '2026-12-17T12:30:45Z 090-1234-5678', '1234-5678'],
  ['a phone glued to the fraction of an ISO time', '2026-12-17T12:30:45.090-1234-5678', '090-1234'],
  ['a phone after the fraction, with a space', '2026-12-17T12:30:45.090-1234 5678', '090-1234'],
  ['a shorter phone after the fraction, with a space', '2026-12-17T12:30:45.012-0500 123', '012-0500'],
  ['a phone glued to an ISO hour', '2026-12-17T12:30:03.1234-5678', '1234-5678'],
  ['an email that starts like an ISO time', '2026-12-17T12:30:45Z@example.com', 'Z@example.com'],
  ['a compact stamp: a 14-digit number', 'id 20261217123045 ok', '20261217123045'],
  ['epoch milliseconds: a 13-digit number', 'id 1797512148573 ok', '1797512148573'],
]

/** Kept: a full ISO time, with the date, the T and the zone. Nothing else is certain enough (lead, 2026-12-18). */
const TIMES = [
  '2026-12-17T12:30:45Z',
  '2026-12-17T12:30:45.123Z',
  '2026-12-17T12:30:45+09:00',
  '2026-12-17T12:30:45.123-0500',
  '2026-12-17T12:30:45.123456-05:00',
]

type Next = (below: number) => number

/** mulberry32: small and seeded, so every machine draws the same numbers. */
function seeded(seed: number): Next {
  let a = seed
  return (below) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below)
  }
}

const two = (n: number) => String(n).padStart(2, '0')
const digits = (next: Next, n: number) => Array.from({ length: n }, () => next(10)).join('')
const monthDay = (next: Next) => `${two(1 + next(12))}${two(1 + next(28))}`
const clock = (next: Next) => `${two(next(24))}${two(next(60))}`

const RANDOM: Record<string, (next: Next) => string> = {
  '13-digit national IDs that start with 1': (next) => `1${digits(next, 12)}`,
  '12-digit national IDs shaped like a date, in groups of four': (next) => `20${two(next(100))}-${monthDay(next)}-${clock(next)}`,
  'phones glued to an ISO time': (next) => `2026-12-17T${two(next(24))}:${two(next(60))}:${two(next(60))}.0${two(next(100))}-${digits(next, 4)}-${digits(next, 4)}`,
  'birthday emails': (next) => `${1950 + next(60)}${monthDay(next)}@example.com`,
}

describe.each(Object.entries(LAYERS))('personal data shaped like a time, %s', (_name, scrub) => {
  it.each(HOSTILE)('%s is redacted', (_what, text, secret) => {
    expect(text).toContain(secret)
    const out = scrub(text)
    expect(out).not.toContain(secret)
    expect(out).toContain('[REDACTED_')
  })

  it.each(Object.entries(RANDOM))('%s: none of 2,000 gets through', (_what, make) => {
    const next = seeded(20261218)
    const leaked = Array.from({ length: 2000 }, () => make(next)).filter((value) => scrub(`x ${value} y`).includes(value))
    expect(leaked.length).toBe(0)
  })

  it.each(TIMES)('the time %s is kept', (time) => {
    expect(scrub(`at ${time}, then froze`)).toBe(`at ${time}, then froze`)
  })
})

// The SDK's card pattern starts at 13 digits, so a bare 12-digit number is the server's to cut.
it('a bare 12-digit national ID shaped like a date is redacted at ingest', () => {
  expect(scrubText('no 201201011234 ok')).not.toContain('201201011234')
  const next = seeded(20261218)
  const values = Array.from({ length: 2000 }, () => `20${two(next(100))}${monthDay(next)}${clock(next)}`)
  expect(values.filter((value) => scrubText(`x ${value} y`).includes(value)).length).toBe(0)
})
