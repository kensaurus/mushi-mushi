import { describe, expect, it } from 'vitest'
import { siteCheckBlocker, siteCheckCap, siteCheckLine } from './ScreensSiteCheck'

describe('Check my website', () => {
  it('says where the check is, in plain words', () => {
    expect(siteCheckLine(null)).toBe('Finding your pages')
    expect(siteCheckLine({ status: 'running', total: 25, captured: 6, scored: 0, failed: [], step: 'capture' })).toBe('Taking pictures · 6 of 25')
    expect(siteCheckLine({ status: 'running', total: 25, captured: 25, scored: 4, failed: [{ page: 'x', why: 'y' }], step: 'score' })).toBe('Claude is reviewing each page · 4 of 24')
    expect(siteCheckLine({ status: 'running', total: 25, captured: 25, scored: 25, failed: [], step: 'group' })).toBe('Writing the summary…')
  })

  it('states the most it can cost before it starts', () => {
    expect(siteCheckCap({ maxPages: 25, perPageUsd: 0.05, groupUsd: 0.08 })).toBe('$1.33')
  })

  // Live walk 2026-12-01: an empty field and a disabled button, with no reason, while the address loaded or failed.
  it('says beside the button why it cannot run yet', () => {
    const ready = { firecrawl: true }
    expect(siteCheckBlocker({ loading: true, error: null, info: null }, '', false)).toEqual({ reason: "Looking up your app's address…", retry: false })
    expect(siteCheckBlocker({ loading: false, error: 'The server took too long to answer. (TIMEOUT)', info: null }, '', false)).toEqual({
      reason: "Mushi could not load your app's address: The server took too long to answer.",
      retry: true,
    })
    expect(siteCheckBlocker({ loading: false, error: null, info: { firecrawl: false } }, 'https://a.example', false)?.reason).toMatch(/web research key/)
    expect(siteCheckBlocker({ loading: false, error: null, info: ready }, '  ', false)?.reason).toBe("Enter your site's address to check it.")
    expect(siteCheckBlocker({ loading: false, error: null, info: ready }, 'https://a.example', false)).toBeNull()
    expect(siteCheckBlocker({ loading: true, error: null, info: null }, '', true)).toBeNull()
  })
})
