/**
 * @vitest-environment jsdom
 *
 * Which version each store has: the one on sale, a newer one with its state in plain words, how
 * old the reading is, and never a word that reads as released when a store was not read.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StoreVersions, sortStoreApps, type StoreLine } from './StoreVersions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const line = (over: Partial<StoreLine> = {}): StoreLine => ({ store: 'app_store', status: 'read', readAt: ago(0.2), reason: null, reviewKnown: true, live: { version: '2.0.0', state: 'released', rolloutPct: null }, next: null, ...over })
const next = (state: string, rolloutPct: number | null = null, version: string | null = '2.1.0') => ({ version, state, rolloutPct })

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const show = async (apps: Array<{ projectId: string; name: string; stores?: StoreLine[] }>) => {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(StoreVersions, { apps }))))
  return host.textContent ?? ''
}
const one = (...stores: StoreLine[]) => show([{ projectId: 'a', name: 'Sample app', stores }])

describe('StoreVersions', () => {
  it('shows the version on sale and the newer one with its state', async () => {
    const text = await one(line({ next: next('waiting_for_review') }), line({ store: 'google_play', next: next('rolling_out', 20) }))
    expect(text).toContain('App Store')
    expect(text).toContain('Google Play')
    const pills = [...host.querySelectorAll('[data-testid="status-pill"]')].map((p) => [p.getAttribute('data-status'), p.textContent])
    expect(pills).toEqual([['passed', 'Released'], ['waiting', 'Waiting for review'], ['passed', 'Released'], ['running', 'Rolling out 20%']])
    expect(text).toContain('2.0.0')
    expect(text).toContain('2.1.0')
  })

  it('marks a reading older than two days as old', async () => {
    expect(await one(line())).not.toContain('Old reading')
    expect(await one(line({ readAt: ago(4) }))).toMatch(/Old reading.*4 days ago/)
  })

  it('never says released for a failed read, a missing connection or a state it does not know', async () => {
    const text = await one(
      line({ status: 'not_checked', live: null, reason: 'App Store Connect rejected the credential.' }),
      line({ store: 'google_play', status: 'not_connected', live: null, readAt: null }),
    )
    expect(text).toContain('Not checked')
    expect(text).toContain('App Store Connect rejected the credential.')
    expect(text).toContain('Not connected')
    expect(text).not.toContain('Released')
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/portfolio?tab=spend#portfolio-connectors')
    expect(await one(line({ live: null, next: next('a_state_from_the_future') }))).toContain('State not known')
  })

  it('says it when Google did not give the review state', async () => {
    const play = { store: 'google_play' as const, reviewKnown: false, live: { version: '2.0.0', state: 'for_everyone', rolloutPct: null } }
    const text = await one(line(play))
    expect(text).toContain('Full release, review not checked')
    expect(host.querySelector('[data-testid="store-review-unknown"]')).not.toBeNull()
    await one(line())
    expect(host.querySelector('[data-testid="store-review-unknown"]')).toBeNull()
  })

  it('lists only phone apps, and offers the connection when there is none', async () => {
    const text = await show([{ projectId: 'w', name: 'Only a website', stores: [] }, { projectId: 'a', name: 'Sample app', stores: [line()] }])
    expect(text).not.toContain('Only a website')
    expect(await show([{ projectId: 'w', name: 'Only a website', stores: [] }])).toContain('Connect a store')
  })

  it('puts what needs you first', () => {
    const app = (name: string, ...stores: StoreLine[]) => ({ projectId: name, name, stores })
    expect(sortStoreApps([
      app('b-fine', line()),
      app('a-fine', line()),
      app('review', line({ next: next('in_review') })),
      app('approved', line({ next: next('approved') })),
      app('rejected', line(), line({ store: 'google_play', next: next('rejected') })),
    ]).map((a) => a.name)).toEqual(['rejected', 'approved', 'review', 'a-fine', 'b-fine'])
  })
})
