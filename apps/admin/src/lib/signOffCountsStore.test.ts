/**
 * @vitest-environment jsdom
 */

/**
 * The sidebar's Sign-offs badge keeps the last counts across a reload (completion review
 * 2026-12-14: it went blank after a full page reload until Home or Sign-offs was opened again),
 * for SIGN_OFF_COUNTS_TTL_MS, and never for another signed-in user. A reload is simulated by
 * loading the module again (vi.resetModules) with the same sessionStorage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HeldCounts } from './heldCounts'

const P = '22222222-2222-4222-8222-222222222222'
const COUNTS: HeldCounts = { shipped: 9, unreviewed: 4, high: 2, highUnreviewed: 1 }
const load = () => import('./signOffCountsStore')

beforeEach(() => {
  window.sessionStorage.clear()
  vi.resetModules()
})
afterEach(() => vi.useRealTimers())

describe('sign-off counts across a reload', () => {
  it('shows the last counts after a reload', async () => {
    ;(await load()).publishSignOffCounts(P, COUNTS)
    vi.resetModules()
    const reloaded = await load()
    expect(reloaded.knownSignOffCounts(P)).toEqual(COUNTS)
    // The same object on every read until a new one (useSyncExternalStore needs a stable snapshot).
    expect(reloaded.knownSignOffCounts(P)).toBe(reloaded.knownSignOffCounts(P))
  })

  it('drops counts older than the TTL at the reload', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-14T10:00:00Z') })
    const first = await load()
    first.publishSignOffCounts(P, COUNTS)
    vi.setSystemTime(new Date(Date.now() + first.SIGN_OFF_COUNTS_TTL_MS + 1))
    vi.resetModules()
    expect((await load()).knownSignOffCounts(P)).toBeNull()
  })

  it('forgets them when the signed-in user changes, across a reload too', async () => {
    const store = await load()
    store.publishSignOffCounts(P, COUNTS)
    store.forgetSignOffCounts()
    expect(store.knownSignOffCounts(P)).toBeNull()
    expect(window.sessionStorage.getItem(store.SIGN_OFF_COUNTS_STORAGE_KEY)).toBeNull()
    vi.resetModules()
    expect((await load()).knownSignOffCounts(P)).toBeNull()
  })

  it('ignores an unreadable stored value, and works when storage throws', async () => {
    window.sessionStorage.setItem('mushi:sign-off-counts:v1', '{not json')
    expect((await load()).knownSignOffCounts(P)).toBeNull()
    vi.resetModules()
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const store = await load()
    store.publishSignOffCounts(P, COUNTS)
    expect(store.knownSignOffCounts(P)).toEqual(COUNTS)
    spy.mockRestore()
  })

  it('tells a subscriber about a new read', async () => {
    const store = await load()
    const heard = vi.fn()
    const stop = store.subscribeSignOffCounts(heard)
    store.publishSignOffCounts(P, COUNTS)
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
  })
})
