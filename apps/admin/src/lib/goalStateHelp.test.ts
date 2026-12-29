import { describe, expect, it } from 'vitest'
import { goalStateHelp } from './goalStateHelp'
import type { TileNumber } from './promiseTiles'

const n = (over: Partial<TileNumber>) => ({ id: 'intent_share', state: 'cant_tell', n: 14, populationKind: 'your_users', visits: null, ...over }) as TileNumber

describe('goalStateHelp', () => {
  it("Can't tell yet: too little was counted, how much, and that time answers it", () => {
    const help = goalStateHelp(n({}))!
    expect(help.missing).toBe('Too little was counted to be sure (14 reports). The true share can be above or below the target.')
    expect(help.next).toContain('nothing to set')
    expect(goalStateHelp(n({ id: 'visit_lcp_p75' }))!.missing).toContain('Too few visits')
    expect(goalStateHelp(n({ id: 'ai_vs_hand_regression' }))!.missing).toContain('Too few fixes')
  })

  it("Can't tell yet on old data: new data is missing, not more of it", () => {
    expect(goalStateHelp(n({ stale: true }))!.missing).toMatch(/^New data is missing\./)
  })

  it('Measured, no target: the target is what is missing, and nobody here can set it', () => {
    const help = goalStateHelp(n({ id: 'body_reports', state: 'no_target' }))!
    expect(help.missing).toContain('A target is missing.')
    expect(help.next).toContain('nothing to set')
  })

  it('says nothing beside a state that already says what to do', () => {
    for (const state of ['meets', 'needs_you', 'partly_checked', 'not_measured', 'planned'] as const) expect(goalStateHelp(n({ state }))).toBeNull()
  })
})
