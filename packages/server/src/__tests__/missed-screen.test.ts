/**
 * FILE: packages/server/src/__tests__/missed-screen.test.ts
 * PURPOSE: A capture that shows another screen's picture was not that screen
 *          (Cheezu 2026-12-07: seven named tiles were the home screen).
 */
import { describe, expect, it } from 'vitest'
import { classifyMisses, comparesPictures, deepLinkOf, missedScreens, notReachedNote } from '../../supabase/functions/_shared/missed-screen.ts'

const home = 'aaaaaaaaaaaaaaaa'
/** One bit off home: near-identical pixels. */
const near = 'aaaaaaaaaaaaaaab'
/** A different picture. */
const other = '0000000000000000'

describe('a capture that did not reach its screen', () => {
  it('two captures of the same pixels under different names: the other name did not reach, and names the link', () => {
    const missed = missedScreens([
      { key: '/', label: 'Launch screen', shotHash: home, deepLink: '/' },
      { key: '/changelog', label: 'Changelog', shotHash: home, deepLink: '/changelog' },
    ])
    // Neither capture read words: the picture alone, not a confirmed miss.
    expect(missed).toEqual([{ key: '/changelog', shown: 'Launch screen', deepLink: '/changelog', confirmed: false }])
    expect(notReachedNote('/changelog')).toBe("Didn't reach this screen: /changelog")
  })

  it('a near-identical picture of home is the same miss; a different picture is that screen', () => {
    const missed = missedScreens([
      { key: '/', label: 'Home', shotHash: home },
      { key: '/open', label: 'Open', shotHash: near, deepLink: '/open' },
      { key: '/settings', label: 'Settings', shotHash: other, deepLink: '/settings' },
    ])
    expect(missed.map((m) => m.key)).toEqual(['/open'])
  })

  it('a match against another named screen is not a miss, and a picture 6 bits off home is not home', () => {
    const hash = 'ab'.repeat(32)
    expect(missedScreens([
      { key: '/frame', label: 'Frame', captureHash: hash, shotHash: home, deepLink: '/frame' },
      { key: '/direct', label: 'Direct', captureHash: hash, shotHash: home, deepLink: '/direct' },
    ])).toEqual([])
    const six = 'aaaaaaaaaaaaaa95'
    expect(missedScreens([
      { key: '/', label: 'Home', shotHash: home },
      { key: '/open', label: 'Open', shotHash: six, deepLink: '/open' },
    ])).toEqual([])
  })

  it('a full app link is kept instead of the screen key', () => {
    const missed = missedScreens([
      { key: '/', label: 'Launch screen', shotHash: home },
      { key: '/changelog', label: 'Changelog', shotHash: home, deepLink: 'cheezu://changelog' },
    ])
    expect(missed).toEqual([{ key: '/changelog', shown: 'Launch screen', deepLink: 'cheezu://changelog', confirmed: false }])
    expect(deepLinkOf({ link: 'cheezu://changelog', path: '/changelog' }, '/changelog')).toBe('cheezu://changelog')
  })

  it('a picture within 2 bits of home whose words differ keeps its score; the same words do not', () => {
    const homeWords = { text: 'What are you doing today? Pick one.', controls: ['Today'] }
    const different = missedScreens([
      { key: '/', label: 'Launch screen', shotHash: home, ...homeWords },
      { key: '/open', label: 'Open', shotHash: near, text: 'Open a direct chat with someone new today.', controls: ['Send'], deepLink: '/open' },
    ])
    expect(different).toEqual([])
    const same = missedScreens([
      { key: '/', label: 'Launch screen', shotHash: home, ...homeWords },
      { key: '/open', label: 'Open', shotHash: near, ...homeWords, deepLink: 'cheezu://open' },
    ])
    expect(same).toEqual([{ key: '/open', shown: 'Launch screen', deepLink: 'cheezu://open', confirmed: true }])
  })

  // Mushi's review of #1415: a stored route or screen key is not the link that was tried.
  it('names only a link the capture recorded; without one the note has no link', () => {
    expect(deepLinkOf({ path: '/changelog' }, '/changelog')).toBeNull()
    expect(deepLinkOf({}, '/changelog')).toBeNull()
    expect(deepLinkOf({ link: 'not a link' }, '/x')).toBeNull()
    expect(notReachedNote(null)).toBe("Didn't reach this screen.")
    expect(missedScreens([
      { key: '/', label: 'Launch screen', shotHash: home },
      { key: '/changelog', label: 'Changelog', shotHash: home, deepLink: null },
    ])).toEqual([{ key: '/changelog', shown: 'Launch screen', deepLink: null, confirmed: false }])
  })

  it('another address of home is home, not a miss', () => {
    expect(missedScreens([
      { key: '/', label: 'Home', shotHash: home, text: 'Welcome' },
      { key: '/home', label: 'Home page', shotHash: home, text: 'Welcome' },
      { key: '/?tab=new', label: 'New', shotHash: home, text: 'Welcome' },
    ])).toEqual([])
  })

  it('a possible miss never replaces a score or the capture\'s own "Not checked" reason, and names no link', () => {
    const row = (path: string, more: object = {}) => ({ path, label: path, thumbs: { shot: home }, facts: { link: `cheezu:/${path}` }, score: null, note: null, ...more })
    const m = classifyMisses([row('/', { score: 8 }), row('/a'), row('/b', { score: 6 }), row('/c', { note: 'Not checked: The app showed Pair instead.' })])
    expect([...m.values()]).toEqual([{ key: '/a', shown: '/', deepLink: null, confirmed: false }])
  })

  it('compares pictures for a capture on any platform and for a run that recorded none, never for a website check', () => {
    expect(comparesPictures({ start_url: null, platform: 'android' })).toBe(true)
    expect(comparesPictures({ start_url: null, platform: null })).toBe(true)
    expect(comparesPictures({ start_url: null, platform: '' })).toBe(true)
    expect(comparesPictures({ start_url: null, platform: 'web' })).toBe(true)
    expect(comparesPictures({ start_url: null, platform: 'other' })).toBe(true)
    expect(comparesPictures({ start_url: 'https://app.example', platform: 'web' })).toBe(false)
    expect(comparesPictures({ start_url: 'https://app.example', platform: null })).toBe(false)
    expect(comparesPictures({ start_url: null, platform: 'android', current_progress: { kind: 'branch_capture' } })).toBe(false)
  })
})
