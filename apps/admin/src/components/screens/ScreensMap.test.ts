import { describe, expect, it } from 'vitest'
import { mapShape, siteTagWords, tileStatus } from './ScreensMap'
import type { UxScorecardRow } from '../../lib/uxScorecard'

// Live re-score 2026-12-05: a capture's 23 unscored screens read "Nothing to fix" on the Overview.
describe("a screen's line under its picture", () => {
  const none = { serious: 0, other: 0 }
  const row = {} as UxScorecardRow

  it('says Not scored for a screen Claude never reviewed, never Nothing to fix', () => {
    expect(tileStatus({ row: null }, null, none)).toBe('Not scored')
  })

  it('keeps Nothing to fix for a reviewed screen with no problems', () => {
    expect(tileStatus({ row }, null, none)).toBe('Nothing to fix')
  })

  // 2026-12-05 hhtp: its words could not be read, so the review saw the picture only.
  it('says a screen had no readable text when the app never idles, and still gives its problems', () => {
    expect(tileStatus({ row: { ...row, noText: true } }, null, none)).toBe('No screen text (app never idles) · Nothing to fix')
    expect(tileStatus({ row: { ...row, noText: true } }, null, { serious: 1, other: 0 })).toMatch(/^No screen text \(app never idles\) · 1 serious/)
  })

  it('names why a screen was left out before anything else', () => {
    expect(tileStatus({ row: null, notChecked: 'its link did not open' }, null, none)).toBe('Not checked')
    // The CLI's BLANK_SCREEN_REASON (capture-routes.ts), word for word: a blank screen is not captured, not "not checked".
    expect(tileStatus({ row: null, notChecked: 'Blank screen: the app drew no words or labels, even after a second wait.' }, null, none)).toBe('Not captured: blank screen')
    expect(tileStatus({ row: null, notFound: true }, null, none)).toBe('Not found on your site')
    expect(tileStatus({ row: null, notLoaded: true }, null, none)).toBe('Did not finish loading')
    expect(tileStatus({ row }, 'Launch screen', none)).toBe('Same as Launch screen')
  })

  it('says a capture that landed on another screen did not reach this one, and names the link', () => {
    expect(tileStatus({ row, notReached: '/changelog' }, null, { serious: 2, other: 1 })).toBe("Didn't reach this screen · /changelog")
    expect(tileStatus({ row: null, notReached: '' }, null, none)).toBe("Didn't reach this screen")
    expect(tileStatus({ row: null, looksLikeHome: true }, null, none)).toBe('Looks like the launch screen')
  })
})

// ADR 0078: a desktop capture forced into a 9:16 box showed a thin slice of the page.
describe("the screen grid takes the pictures' own shape", () => {
  it('starts with the shape the check suggests, before any picture has loaded', () => {
    expect(mapShape([], 'landscape')).toBe('landscape')
    expect(mapShape([], 'portrait')).toBe('portrait')
  })

  it('is landscape when most pictures are wider than tall, portrait otherwise', () => {
    expect(mapShape([1.6, 1.6, 0.46], 'portrait')).toBe('landscape')
    expect(mapShape([0.46, 0.46, 1.6], 'landscape')).toBe('portrait')
    // A square picture is not wide.
    expect(mapShape([1, 1], 'landscape')).toBe('portrait')
  })
})

// glot.it, 5 Dec 2026: SEO pages, a redirect and a guest state all read as "your app".
describe("a website check's tile says what its page is", () => {
  const none = { serious: 0, other: 0 }
  const row = {} as UxScorecardRow

  it('names a public page, a signed-out guest state, a redirect and look-alikes', () => {
    expect(siteTagWords({ kind: 'public', like: 20 })).toEqual(['Public page', '1 of 20 pages like this'])
    expect(siteTagWords({ kind: 'app', guest: true })).toEqual(['Signed out: needs a sign-in to show its real content'])
    expect(siteTagWords({ kind: 'app', final: '/glot-it/account?tab=preferences' })).toEqual(['Opens /glot-it/account?tab=preferences'])
    expect(siteTagWords({ kind: 'app' })).toEqual([])
    expect(siteTagWords(null)).toEqual([])
    expect(tileStatus({ row, site: { kind: 'app', final: '/account?tab=preferences' } }, null, none)).toBe('Nothing to fix · Opens /account?tab=preferences')
  })

  it('shows a folded look-alike as the same as the page it folded into, never as not scored', () => {
    expect(tileStatus({ row: null, site: { kind: 'app', same: '/glot-it/settings' } }, null, none)).toBe('Same as /glot-it/settings')
  })
})
