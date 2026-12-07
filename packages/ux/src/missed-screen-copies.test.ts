/**
 * FILE: packages/ux/src/missed-screen-copies.test.ts
 * PURPOSE: The missed-screen rules live in two copies: the uploader's (packages/ux) and the
 *          server's (functions/_shared). The same cases run through both, so they cannot drift.
 */
import { describe, expect, it } from 'vitest'
import * as ux from './missed-screen.js'
import * as server from '../../server/supabase/functions/_shared/missed-screen.ts'

const home = 'aaaaaaaaaaaaaaaa'
const near = 'aaaaaaaaaaaaaaab'
const far = '0000000000000000'
const words = { text: 'What are you doing today? Pick one.', controls: ['Today'] }

const cases: Array<{ name: string; pages: ux.ShotPage[] }> = [
  { name: 'same picture, same words: confirmed', pages: [{ key: '/', label: 'Launch screen', shotHash: home, ...words }, { key: '/changelog', label: 'Changelog', shotHash: near, ...words, deepLink: 'cheezu://changelog' }] },
  { name: 'same picture, different words: kept', pages: [{ key: '/', label: 'Home', shotHash: home, ...words }, { key: '/open', label: 'Open', shotHash: near, text: 'Open a chat.', controls: ['Send'] }] },
  { name: 'same picture, no words: picture only', pages: [{ key: '/', label: 'Today', shotHash: home }, { key: '/frame', label: 'Frame', shotHash: home, deepLink: null }] },
  { name: 'different picture: kept', pages: [{ key: '/', label: 'Home', shotHash: home }, { key: '/x', label: 'X', shotHash: far }] },
  { name: 'another address of home: kept', pages: [{ key: '/', label: 'Home', shotHash: home, ...words }, { key: '/home', label: 'Start', shotHash: home, ...words }] },
  { name: 'no home screen: nothing', pages: [{ key: '/a', label: 'A', shotHash: home }, { key: '/b', label: 'B', shotHash: home }] },
]

describe('the two copies of the missed-screen rules agree', () => {
  for (const c of cases) {
    it(c.name, () => {
      expect(ux.missedScreens(c.pages)).toEqual(server.missedScreens(c.pages))
    })
  }

  it('name the same link, the same way, and write the same note', () => {
    for (const facts of [{ link: 'cheezu://changelog', path: '/changelog' }, { path: '/changelog' }, {}, { link: 'nope' }]) {
      expect(ux.attemptedLink(facts, '/changelog')).toBe(server.deepLinkOf(facts, '/changelog'))
    }
    for (const link of ['cheezu://changelog', null]) expect(ux.notReachedNote(link)).toBe(server.notReachedNote(link))
    expect(ux.LOOKS_LIKE_HOME_NOTE).toBe(server.LOOKS_LIKE_HOME_NOTE)
  })
})
