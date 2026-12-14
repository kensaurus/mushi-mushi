import { describe, expect, it } from 'vitest'
import { afterDeployLine, siteCheckAction, siteCheckBlocker, siteCheckCap, siteCheckEndLine, siteCheckLine, siteCheckPrefill } from './ScreensSiteCheck'

describe('Check my website', () => {
  it('says where the check is, in plain words', () => {
    expect(siteCheckLine(null)).toBe('Finding your pages')
    expect(siteCheckLine({ status: 'running', total: 25, captured: 6, scored: 0, failed: [], step: 'capture' })).toBe('Taking pictures · 6 of 25')
    expect(siteCheckLine({ status: 'running', total: 25, captured: 25, scored: 4, failed: [{ page: 'x', why: 'y' }], step: 'score' })).toBe('Claude is reviewing each page · 4 of 24')
    expect(siteCheckLine({ status: 'running', total: 25, captured: 25, scored: 25, failed: [], step: 'group' })).toBe('Writing the summary…')
  })

  it('leads with what the check covers, and says when it is learning the not-found page', () => {
    expect(siteCheckLine({ status: 'running', total: 6, captured: 0, scored: 0, failed: [], step: 'probe', scopeLabel: 'Your app, signed out' })).toBe('Your app, signed out · Opening a page your site does not have, to know its not-found page')
    expect(siteCheckLine({ status: 'running', total: 6, captured: 3, scored: 0, failed: [], step: 'capture', scopeLabel: 'Public pages' })).toBe('Public pages · Taking pictures · 3 of 6')
  })

  it('says a self-hosted Firecrawl cannot take the pictures, instead of failing later', () => {
    const why = 'Your Firecrawl server cannot take screenshots: its self-hosted version has no engine for it. Screens uses your own computer for pictures: Connect, then Worker.'
    expect(siteCheckBlocker({ loading: false, error: null, info: { firecrawl: true, firecrawlCannot: why } }, 'https://glot.example', false)).toEqual({ reason: why, retry: false })
  })

  it('states the most it can cost before it starts', () => {
    expect(siteCheckCap({ maxPages: 25, perPageUsd: 0.05, groupUsd: 0.08 })).toBe('$1.33')
  })

  // Live walk 2026-12-01: an empty field and a disabled button, with no reason, while the address loaded or failed.
  it('says beside the button why it cannot run yet', () => {
    const ready = { firecrawl: true }
    expect(siteCheckBlocker({ loading: true, error: null, info: null }, '', false)).toEqual({ reason: "Looking up your app's address…", retry: false })
    expect(siteCheckBlocker({ loading: false, error: 'The server took too long to answer. (TIMEOUT)', info: null }, '', false)).toEqual({
      reason: "Mushi Mushi could not load your app's address: The server took too long to answer.",
      retry: true,
    })
    expect(siteCheckBlocker({ loading: false, error: null, info: { firecrawl: false } }, 'https://a.example', false)?.reason).toMatch(/web research key/)
    expect(siteCheckBlocker({ loading: false, error: null, info: ready }, '  ', false)?.reason).toBe("Enter your site's address to check it.")
    expect(siteCheckBlocker({ loading: false, error: null, info: ready }, 'https://a.example', false)).toBeNull()
    expect(siteCheckBlocker({ loading: true, error: null, info: null }, '', true)).toBeNull()
  })
})

// Owner 2026-12-04: the console moved to mushi.kensaur.us (ADR 0091); Screens kept offering kensaur.us/mushi-mushi.
describe('an app that moved', () => {
  const moved = { from: 'https://kensaur.us/mushi-mushi', to: 'https://mushi.kensaur.us', lastSeenFrom: '2026-10-22T00:52:06Z', lastSeenTo: '2026-12-04T05:16:53Z' }

  it('fills in where the app runs now, and saves it before checking', () => {
    const info = { url: 'https://kensaur.us/mushi-mushi', suggested: null, moved, canSave: true }
    expect(siteCheckPrefill(info)).toBe('https://mushi.kensaur.us')
    expect(siteCheckAction(info, 'https://mushi.kensaur.us')).toEqual({ label: "Use https://mushi.kensaur.us as this app's address", save: true })
    // Checking the old address on purpose does not save anything.
    expect(siteCheckAction(info, 'https://kensaur.us/mushi-mushi')).toEqual({ label: 'Check my site', save: false })
    // Someone who cannot save is only told.
    expect(siteCheckAction({ ...info, canSave: false }, 'https://mushi.kensaur.us').save).toBe(false)
  })

  it('takes the address Overview sent, and keeps a saved address that did not move', () => {
    expect(siteCheckPrefill({ url: 'https://mushi.kensaur.us/', suggested: null, moved: null }, 'https://mushi.kensaur.us')).toBe('https://mushi.kensaur.us')
    expect(siteCheckPrefill({ url: 'https://glot.example', suggested: null, moved: null })).toBe('https://glot.example')
    expect(siteCheckPrefill({ url: null, suggested: 'https://kensaur.us/yen-yen', moved: null }, 'javascript:alert(1)')).toBe('https://kensaur.us/yen-yen')
    // A different saved address is a plain check (a retry of a sub-path is never saved as the app's address).
    expect(siteCheckAction({ url: 'https://glot.example', canSave: true, moved: null }, 'https://glot.example/app')).toEqual({ label: 'Check my site', save: false })
  })
})

describe('afterDeployLine (check again after each deploy)', () => {
  it('says what repeats, how often and the cost, for an owner or admin', () => {
    expect(afterDeployLine({ on: false, kind: 'site', why: null }, true, '$1.33')).toEqual({ text: 'About 10 minutes after each production deploy, at most once a day, Mushi Mushi checks your website again, signed out. Each check costs at most $1.33.', enabled: true })
  })

  // Walk r8 #25: under "Check my website" (signed out) the line said "Mushi checks its
  // signed-in pages, on your computer again", which read as this card's own check.
  it('in the signed-out card, says when the check that repeats is the signed-in one', () => {
    const t = afterDeployLine({ on: true, kind: 'signed_in', why: null }, true, '$1.33').text
    expect(t).not.toContain('its signed-in pages')
    expect(t).toContain('your signed-in check again, on your computer (your newest check, not this signed-out one)')
  })

  it('cannot be turned on when the last check is one Mushi cannot repeat, and says why', () => {
    expect(afterDeployLine({ on: false, kind: null, why: 'Your last check was of the phone app.' }, true, '$1.33')).toEqual({ text: 'Your last check was of the phone app.', enabled: false })
    // Already on: it can still be turned off.
    expect(afterDeployLine({ on: true, kind: null, why: 'x' }, true, '$1.33').enabled).toBe(true)
  })

  it('is read-only for members', () => {
    expect(afterDeployLine({ on: true, kind: 'site', why: null }, false, '$1.33')).toEqual({ text: 'On. Only an owner or admin can change it.', enabled: false })
  })
})

// Completion review 2026-12-14 (T4/M3): a check Firecrawl stopped did not run; it is never "did not finish".
describe('siteCheckEndLine', () => {
  it('says Did not run with the reason, else that the check did not finish', () => {
    expect(siteCheckEndLine({ didNotRun: 'The Firecrawl account is out of credits.' })).toEqual({ didNotRun: true, text: 'Did not run: The Firecrawl account is out of credits.' })
    expect(siteCheckEndLine({ didNotRun: null })).toEqual({ didNotRun: false, text: 'The check did not finish. Its reason is shown above.' })
    expect(siteCheckEndLine({})).toMatchObject({ didNotRun: false })
  })
})
