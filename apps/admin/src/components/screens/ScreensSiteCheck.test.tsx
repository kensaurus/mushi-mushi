import { describe, expect, it } from 'vitest'
import { siteCheckCap, siteCheckLine } from './ScreensSiteCheck'

describe('Check my website', () => {
  it('says where the check is, in plain words', () => {
    expect(siteCheckLine(null)).toBe('Finding your pages')
    expect(siteCheckLine({ status: 'running', total: 25, captured: 6, scored: 0, failed: [], step: 'capture' })).toBe('Taking pictures · 6 of 25')
    expect(siteCheckLine({ status: 'running', total: 25, captured: 25, scored: 4, failed: [{ page: 'x', why: 'y' }], step: 'score' })).toBe('Claude is reviewing each page · 4 of 24')
  })

  it('states the most it can cost before it starts', () => {
    expect(siteCheckCap({ maxPages: 25, perPageUsd: 0.05, groupUsd: 0.08 })).toBe('$1.33')
  })
})
