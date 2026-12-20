import { describe, expect, it, vi } from 'vitest'
import { firstViewToday, isAutomatedBrowser, recordRouteView, routePattern } from './routeViews'

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }
}

describe('routePattern', () => {
  it('keeps plain console routes and drops query, hash and trailing slash', () => {
    expect(routePattern('/reports')).toBe('/reports')
    expect(routePattern('/fixes/?view=pipeline#x')).toBe('/fixes')
    expect(routePattern('/')).toBe('/')
  })

  it('never sends an id, a number, a team slug or an address', () => {
    expect(routePattern('/reports/0b9db1f0-1234-4abc-8def-0123456789ab')).toBe('/reports/:id')
    expect(routePattern('/content/42')).toBe('/content/:id')
    expect(routePattern('/reports/b0b9db1fdeadbeef')).toBe('/reports/:id')
    expect(routePattern('/org/acme-team/settings/members')).toBe('/org/:slug/settings/members')
    expect(routePattern('/users/someone@example.com')).toBe('/users/:id')
    expect(routePattern('/projects/qa-coverage/x%40y')).toBe('/projects/qa-coverage/:id')
  })

  it('skips sign-in and email flows', () => {
    for (const p of ['/login', '/signup', '/reset-password', '/auth/confirm', '/email/reporter', '/invite/accept', '/cli-auth', '/mcp-auth', '/rewards/payout/complete', '/rewards/payout/onboard']) {
      expect(routePattern(p)).toBeNull()
    }
  })
})

describe('firstViewToday', () => {
  it('answers true once per pattern per UTC day', () => {
    const s = memoryStorage()
    const day1 = new Date('2026-12-06T10:00:00Z')
    expect(firstViewToday('/reports', day1, s)).toBe(true)
    expect(firstViewToday('/reports', new Date('2026-12-06T23:59:00Z'), s)).toBe(false)
    expect(firstViewToday('/fixes', day1, s)).toBe(true)
    expect(firstViewToday('/reports', new Date('2026-12-07T00:01:00Z'), s)).toBe(true)
  })

  it('does not send when storage fails, so a broken dedupe cannot flood the table', () => {
    const broken = { getItem: () => { throw new Error('blocked') }, setItem: () => {} }
    expect(firstViewToday('/reports', new Date(), broken)).toBe(false)
  })
})

describe('recordRouteView', () => {
  it('sends route_viewed with the pattern only, once a day', () => {
    const send = vi.fn()
    const storage = memoryStorage()
    const now = new Date('2026-12-06T10:00:00Z')
    expect(recordRouteView('/reports/0b9db1f0-1234-4abc-8def-0123456789ab?x=1', { now, storage, nav: { webdriver: false }, send })).toBe(true)
    expect(recordRouteView('/reports/11111111-1234-4abc-8def-0123456789ab', { now, storage, nav: { webdriver: false }, send })).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('route_viewed', { route: '/reports/:id' })
  })

  it('sends nothing from a browser driven by automation (agent tabs)', () => {
    const send = vi.fn()
    expect(isAutomatedBrowser({ webdriver: true })).toBe(true)
    expect(recordRouteView('/reports', { storage: memoryStorage(), nav: { webdriver: true }, send })).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('sends nothing without storage', () => {
    const send = vi.fn()
    expect(recordRouteView('/reports', { storage: null, nav: { webdriver: false }, send })).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })
})
