/**
 * The SDK and the server scrub a report alike: host-set names (tags, category,
 * the picked element) lose an email or a key and keep their IDs, and a date or
 * a time is never taken for a card, a phone or an IPv6 address.
 */
import { describe, expect, it } from 'vitest'
import { createPiiScrubber, scrubReport } from '../../../core/src/index'
import type { MushiReport } from '../../../core/src/index'
import { scrubHostFields, scrubText, scrubTrail } from '../../supabase/functions/_shared/scrub-url'

const EMAIL = 'jake@example.com'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'
const ORDER = '090-1234-5678'

const HOST = {
  userCategory: `billing ${EMAIL}`,
  tags: { owner: EMAIL, order: ORDER, beta: true, count: 3 },
  selectedElement: {
    tagName: 'BUTTON',
    id: `row-${EMAIL}`,
    className: `btn ${JWT}`,
    xpath: `//*[@id="${EMAIL}"]/li[12]`,
    textContent: `Mail ${EMAIL} or ${ORDER}`,
  },
}

const LAYERS = {
  SDK: (r: typeof HOST) =>
    scrubReport({ description: '', ...r } as unknown as MushiReport) as unknown as typeof HOST,
  server: (r: typeof HOST) => scrubHostFields(r),
}

describe.each(Object.entries(LAYERS))('host-set fields, %s', (_name, scrub) => {
  it('lose an email or a key', () => {
    const { userCategory, tags, selectedElement } = scrub(HOST)
    const sent = JSON.stringify({ userCategory, tags, selectedElement })
    expect(sent).not.toContain(EMAIL)
    expect(sent).not.toContain(JWT)
  })

  it('keep IDs that look like a phone, and values that are not text', () => {
    const out = scrub(HOST)
    expect(out.tags).toMatchObject({ order: ORDER, beta: true, count: 3 })
    expect(out.selectedElement.tagName).toBe('BUTTON')
    expect(out.selectedElement.xpath).toContain('/li[12]')
  })

  it('cut a phone from the element text, which is page text', () => {
    expect(scrub(HOST).selectedElement.textContent).not.toContain(ORDER)
  })
})

/** Every number pattern on, as the server runs them at ingest. */
const sdk = createPiiScrubber({ ipAddresses: true, ipv6: true })
const TEXT = { SDK: (s: string) => sdk.scrub(s), server: scrubText }

const TIMES = [
  '12:30:45',
  '2026-12-17',
  '2026-12-17 12:30:45',
  '2026-12-17T12:30:45.123Z',
  '2026-12-17T12:30:45.123-0500',
  '2026-12-17T12:30:45+09:00',
  '2026-12-17 1230',
  '20261217123045',
  '20261217 123045123',
  '2026-12-17 - 2026-12-18',
  '1797512148573',
  '17/12/2026 09:05:07',
]
const NOT_TIMES: Array<[string, string]> = [
  ['a phone', '415-555-1212'],
  ['a phone with a country code', '+1 415-555-1212'],
  ['a card', '4111 1111 1111 1111'],
  ['a card with no spaces', '4111111111111111'],
  ['a 13-digit card', '4222222222222'],
  ['an IPv6 address', '2001:db8:12:30:45:6:7:8'],
  ['an IPv6 address that starts like a clock', '12:30:45:1:2:3:4:5'],
  ['an IP address', '203.0.113.7'],
]

describe.each(Object.entries(TEXT))('dates and times, %s', (_name, scrub) => {
  it.each(TIMES)('%s survives', (time) => {
    expect(scrub(time)).toBe(time)
    expect(scrub(`saved at ${time}, then froze`)).toBe(`saved at ${time}, then froze`)
  })

  it.each(NOT_TIMES)('%s is still cut', (_what, value) => {
    expect(scrub(`call ${value} at 12:30:45`)).not.toContain(value)
    expect(scrub(`call ${value} at 12:30:45`)).toContain('at 12:30:45')
  })
})

it('several times in one text go back in order, and a timeline entry keeps its time', () => {
  const text = 'from 2026-12-17 12:30:45 to 2026-12-18T09:00:00Z, jake@example.com at 23:59:59'
  expect(scrubText(text)).toBe('from 2026-12-17 12:30:45 to 2026-12-18T09:00:00Z, [REDACTED_EMAIL] at 23:59:59')
  expect(scrubTrail({ at: '12:30:45', who: 'jake@example.com' })).toEqual({ at: '12:30:45', who: '[REDACTED_EMAIL]' })
})

it('a time does not shield what is beside it', () => {
  for (const [, value] of NOT_TIMES) {
    expect(scrubText(`2026-12-17 ${value}`)).not.toContain(value)
    expect(scrubText(`12:30:45 ${value} 1797512148573`)).not.toContain(value)
  }
})
