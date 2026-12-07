/**
 * FILE: packages/server/src/__tests__/missed-screen.test.ts
 * PURPOSE: A capture that shows another screen's picture was not that screen
 *          (Cheezu 2026-12-07: seven named tiles were the home screen).
 */
import { describe, expect, it } from 'vitest'
import { PNG } from '../../../ux/node_modules/pngjs/lib/png.js'
import { dHash } from '../../../ux/src/image.ts'
import { deepLinkOf, missedScreens, notReachedNote } from '../../supabase/functions/_shared/missed-screen.ts'
import { dHashPng, PHONE_BAR_SHARE } from '../../supabase/functions/_shared/png-dhash.ts'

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
    expect(missed).toEqual([{ key: '/changelog', shown: 'Launch screen', deepLink: 'cheezu://changelog' }])
    expect(deepLinkOf({ link: 'cheezu://changelog', path: '/changelog' }, '/changelog')).toBe('cheezu://changelog')
  })

  it('hashes a stored PNG the same way the capture does, bars included', async () => {
    const p = new PNG({ width: 90, height: 200 })
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 90; x++) {
        const i = (y * 90 + x) * 4
        p.data[i] = p.data[i + 1] = p.data[i + 2] = y < 14 || y > 186 ? x : 30
        p.data[i + 3] = 255
      }
    }
    const bytes = PNG.sync.write(p)
    expect(await dHashPng(bytes, 0)).toBe(dHash(bytes, 0))
    expect(await dHashPng(bytes, PHONE_BAR_SHARE)).toBe(dHash(bytes, PHONE_BAR_SHARE))
  })
})
