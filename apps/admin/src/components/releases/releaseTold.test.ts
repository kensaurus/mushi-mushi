/** How many reporters heard about a release: a missing summary reads "unknown", never "0 told"; a draft says who is still to be told. */

import { describe, expect, it } from 'vitest'
import { hasReportersToTell, toldText } from './releaseTold'

type Told = Parameters<typeof toldText>[0]
const rel = (over: Partial<Told>): Told => ({ status: 'published', credited_reporter_ids: ['u1', 'u2', 'u3'], ...over })

describe('hasReportersToTell', () => {
  it('only a release with someone to tell says so on its row', () => {
    expect(hasReportersToTell(rel({ credit_summary: { credited: 0, told: 0 } }))).toBe(false)
    expect(hasReportersToTell(rel({ credit_summary: { credited: 2, told: 1 } }))).toBe(true)
    expect(hasReportersToTell(rel({ credited_reporter_ids: [] }))).toBe(false)
  })
})

describe('toldText', () => {
  it('counts delivered messages, and says unknown without a summary', () => {
    expect(toldText(rel({ credit_summary: { credited: 3, told: 3 } })).text).toBe('All 3 reporters told')
    expect(toldText(rel({ credit_summary: { credited: 3, told: 1 } }))).toEqual({ text: '1 of 3 reporters told', tone: 'warn' })
    expect(toldText(rel({ credit_summary: { credited: 0, told: 0 } })).text).toBe('No reporters to tell')
    expect(toldText(rel({})).text).toBe('Reporters told: unknown')
    expect(toldText(rel({ status: 'draft' })).text).toBe('3 reporters to tell')
  })
})
