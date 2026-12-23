/**
 * A page's facts from the capture through `mushi-ux upload` to what the server stores: nothing the
 * comparison of two captures reads may get lost on the way, and no secret or address of a person in
 * an error's words may arrive.
 */
import { describe, expect, it } from 'vitest'
import { nativeFacts } from '../../../ux/src/native-facts.ts'
import { UxScorecardFacts } from '../../supabase/functions/_shared/ux-scorecard-io.ts'

const CAPTURED = {
  key: '/list', path: '/list', label: 'List', title: 'My list', breadcrumb: 'Home / List', headings: ['List'], text: 'Words on the page', controls: ['Save', 'New year'],
  links: [{ label: 'New year', to: 'ab12ab12ab12ab12' }], earlyText: 'Loading', settleMs: 1200, axe: { critical: 0, serious: 1, rules: ['r'], targets: [{ rule: 'r', nodes: ['#a'] }] },
  overflowX: true, consoleErrors: 1, errorTexts: ['Failed to load the list'], cls: 0.1, viewport: { width: 1280, height: 800 },
}
const stored = (over: object = {}) => UxScorecardFacts.parse(nativeFacts({ folder: 'x', given: { ...CAPTURED, ...over } }))

describe('uploaded page facts', () => {
  it('arrive as they were captured', () => {
    expect(stored()).toEqual(CAPTURED)
  })

  it('carry no token of an address and no email address in an error', () => {
    const mail = ['someone', 'example.com'].join('@')
    const { errorTexts } = stored({ errorTexts: ['GET https://api.example.com/list?token=secret-value failed', `No account for ${mail}`] })
    expect(errorTexts).toEqual(['GET https://api.example.com/list failed', 'No account for [REDACTED_EMAIL]'])
    // An older CLI sends the words as they are: the server cuts them all the same.
    const old = UxScorecardFacts.parse({ ...CAPTURED, errorTexts: ['GET https://api.example.com/list?token=secret-value failed', `No account for ${mail}`] })
    expect(JSON.stringify(old)).not.toMatch(/secret-value|someone@/)
  })
})
