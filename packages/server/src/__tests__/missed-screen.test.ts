/**
 * FILE: packages/server/src/__tests__/missed-screen.test.ts
 * PURPOSE: A capture that shows another screen's picture was not that screen
 *          (Cheezu 2026-12-07: seven named tiles were the home screen).
 */
import { describe, expect, it } from 'vitest'
import { missedScreens, notReachedNote } from '../../supabase/functions/_shared/missed-screen.ts'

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
    expect(missed).toEqual([{ key: '/changelog', shown: 'Launch screen', deepLink: '/changelog' }])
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

  it('the same capture hash as another named screen is a miss, and that screen is not scored as itself', () => {
    const hash = 'ab'.repeat(32)
    const missed = missedScreens([
      { key: '/frame', label: 'Frame', captureHash: hash, deepLink: '/frame' },
      { key: '/direct', label: 'Direct', captureHash: hash, deepLink: '/direct' },
    ])
    // The first name by key is the screen the picture is; the other did not reach its link.
    expect(missed).toEqual([{ key: '/frame', shown: 'Direct', deepLink: '/frame' }])
  })
})
