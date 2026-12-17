/**
 * The SDK and the server scrub what a host names itself alike: tags, the
 * category and the picked element lose an email or a key and keep their IDs.
 * Which times survive: scrub-hostile-cases.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { scrubReport } from '../../../core/src/index'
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
    nearestTestid: `row-${EMAIL}`,
    route: `/users/${EMAIL}/orders/12?token=opaque-1234`,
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
    expect(sent).not.toContain('opaque-1234')
  })

  it('keep IDs that look like a phone, and values that are not text', () => {
    const out = scrub(HOST)
    expect(out.tags).toMatchObject({ order: ORDER, beta: true, count: 3 })
    expect(out.selectedElement.tagName).toBe('BUTTON')
    expect(out.selectedElement.xpath).toContain('/li[12]')
    expect(out.selectedElement.route).toContain('/orders/12')
  })

  it('cut a phone from the element text, which is page text', () => {
    expect(scrub(HOST).selectedElement.textContent).not.toContain(ORDER)
  })
})

it('several ISO times in one text go back in order, and a timeline entry keeps its own', () => {
  const text = 'from 2026-12-17T12:30:45Z to 2026-12-18T09:00:00+09:00, jake@example.com'
  expect(scrubText(text)).toBe('from 2026-12-17T12:30:45Z to 2026-12-18T09:00:00+09:00, [REDACTED_EMAIL]')
  expect(scrubTrail({ at: '2026-12-17T12:30:45.123-0500', who: 'jake@example.com' })).toEqual({
    at: '2026-12-17T12:30:45.123-0500',
    who: '[REDACTED_EMAIL]',
  })
})
