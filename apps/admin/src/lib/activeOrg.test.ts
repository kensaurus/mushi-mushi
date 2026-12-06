/**
 * @vitest-environment jsdom
 *
 * UW-3 (user walk, 2026-12-06): a second tab on another team wrote the shared team, and this tab's
 * next request went out with it (/onboarding of a new app: "Project not found"); two tabs could
 * switch each other back and forth. Each tab keeps its own team; the shared value only seeds a new
 * tab, and another tab's write never reaches this one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACTIVE_ORG_STORAGE_KEY, TAB_ORG_STORAGE_KEY, getActiveOrgIdSnapshot, setActiveOrgIdSnapshot, subscribeActiveOrg } from './activeOrg'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
})
afterEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
})

describe('the active team is per tab (UW-3)', () => {
  it('another tab writing its team does not change this tab, nor wake its listeners', () => {
    setActiveOrgIdSnapshot(A)
    const listener = vi.fn()
    const off = subscribeActiveOrg(listener)
    // The other tab: writes the shared key; this tab hears a storage event.
    window.localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, B)
    window.dispatchEvent(new StorageEvent('storage', { key: ACTIVE_ORG_STORAGE_KEY, newValue: B }))
    expect(getActiveOrgIdSnapshot()).toBe(A)
    expect(listener).not.toHaveBeenCalled()
    off()
  })

  it('a new tab starts on the last team any tab used', () => {
    window.localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, B)
    expect(getActiveOrgIdSnapshot()).toBe(B)
  })

  it("this tab's own switch is heard, kept for the tab, and seeds the next new tab", () => {
    const listener = vi.fn()
    const off = subscribeActiveOrg(listener)
    setActiveOrgIdSnapshot(A)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(window.sessionStorage.getItem(TAB_ORG_STORAGE_KEY)).toBe(A)
    expect(window.localStorage.getItem(ACTIVE_ORG_STORAGE_KEY)).toBe(A)
    // Writing the same team again is not a change.
    setActiveOrgIdSnapshot(A)
    expect(listener).toHaveBeenCalledTimes(1)
    off()
  })
})
