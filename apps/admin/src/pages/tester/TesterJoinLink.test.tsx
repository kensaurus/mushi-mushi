/**
 * @vitest-environment jsdom
 *
 * "Join to test" on the marketplace sends a person to sign in with
 * `next=/tester/apps/<slug>` (apps/testers/app/join/page.tsx). These tests open
 * that address in the console's own routes: the person ends at the app they
 * picked, and an app that is closed or unknown is named as such.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ signedIn: true, isTester: true, apps: [] as unknown[] }))

vi.mock('../../lib/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({
    session: state.signedIn ? { user: { id: 'u1', email: 'tester@example.com' } } : null,
    user: state.signedIn ? { id: 'u1', email: 'tester@example.com' } : null,
    loading: false,
    isPasswordRecovery: false,
    signOut: vi.fn(),
  }),
}))
vi.mock('../../lib/env', async (importOriginal) => {
  const env = await importOriginal<{ checkEnv: () => object }>()
  return { ...env, checkEnv: () => ({ ...env.checkEnv(), mode: 'cloud', ready: true }) }
})
vi.mock('../../lib/mushi-self', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), initMushiSelf: vi.fn(async () => undefined) }))
vi.mock('../../components/security/SignInSecondStepHost', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  SignInSecondStepHost: ({ children }: { children: unknown }) => children,
  SecondStepGate: ({ children }: { children: unknown }) => children,
}))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: vi.fn(async (path: string) => {
    if (path === '/v1/me/tester-status') return { ok: true, data: { isTester: state.isTester, handle: 'kit', balance: 0, reputation: 0 } }
    if (path === '/v1/tester/enroll') {
      state.isTester = true
      return { ok: true, data: { enrolled: true, created: true } }
    }
    if (path === '/v1/tester/apps') return { ok: true, data: state.apps }
    return { ok: true, data: null }
  }),
}))

import { App } from '../../App'
import { invalidateApiCache } from '../../lib/supabase'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const app = (slug: string, name: string) => ({
  id: `id-${slug}`, slug, name, tagline: null, description: null, heroUrl: null, screenshotsUrls: [], platforms: ['web'],
  webUrl: null, appStoreUrl: null, playStoreUrl: null, publishedAt: '2026-12-01', maxBountyPoints: 100, bountySchedule: [],
  reputationMin: 0, targetCountries: null, languages: [], expertiseTags: [], joined: false, joinedAt: null, accepted30d: 0,
  submitted30d: 0, acceptRate30d: null, lastAcceptedAt: null, avgResponseHours: null, mySubmissions: 0, myAccepted: 0,
  myPointsEarned: 0, meetsReputationGate: true, myReputationScore: 0,
})

let host: HTMLDivElement
let root: Root
let at = ''
const scrolledTo: string[] = []
function Address() {
  const { pathname, search } = useLocation()
  at = pathname + search
  return null
}
const settle = (until: () => boolean) =>
  vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(until()).toBe(true)
  }, { timeout: 20_000 })
const open = async (path: string, until: () => boolean) => {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(App), createElement(Address)))
  })
  await settle(until)
}
const text = () => host.textContent ?? ''

beforeEach(() => {
  Object.assign(state, { signedIn: true, isTester: true, apps: [app('other-app', 'Other App'), app('picked-app', 'Picked App')] })
  invalidateApiCache('/v1/')
  scrolledTo.length = 0
  at = ''
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Element.prototype.scrollIntoView = function (this: Element) { scrolledTo.push(this.id) }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the address "Join to test" comes back to', () => {
  it('opens the Apps page at the app the person picked', async () => {
    await open('/tester/apps/picked-app', () => scrolledTo.length > 0)
    expect(at).toBe('/tester/apps?highlight=picked-app')
    expect(scrolledTo).toContain('tester-app-picked-app')
    expect(document.getElementById('tester-app-picked-app')?.textContent).toContain('You picked this')
    expect(document.getElementById('tester-app-other-app')?.textContent).not.toContain('You picked this')
    expect(text()).not.toContain('not open for testing')
  }, 40_000)

  it('says in plain words that a closed or unknown app is not open, and still lists the others', async () => {
    await open('/tester/apps/closed-app', () => text().includes('Picked App'))
    expect(text()).toContain('That app is not open for testing')
    expect(text()).toContain('You can join any app below.')
    expect(text()).not.toContain('You picked this')
    expect(scrolledTo).toEqual([])
  }, 40_000)

  it('does not point to a list when no app is open', async () => {
    state.apps = []
    await open('/tester/apps/closed-app', () => text().includes('not open for testing'))
    expect(text()).not.toContain('any app below')
    expect(text()).toContain('No apps yet')
  }, 40_000)

  it('keeps the app while a new tester fills in the join form', async () => {
    state.isTester = false
    await open('/tester/apps/picked-app', () => text().includes('Activate my tester profile'))
    expect(at).toBe('/tester/apps/picked-app')
  }, 40_000)

  it('sends a signed-out person to sign in, with the app in the address', async () => {
    state.signedIn = false
    await open('/tester/apps/picked-app', () => at.startsWith('/login'))
    expect(new URLSearchParams(at.split('?')[1]).get('next')).toBe('/tester/apps/picked-app')
  }, 40_000)

  it('keeps the app while a new tester reads the guide first, and opens it once they join there', async () => {
    state.isTester = false
    await open('/tester/apps/picked-app', () => text().includes('See how it works first'))
    const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() })
    await click([...host.querySelectorAll('a')].find((a) => a.textContent === 'See how it works first'))
    await settle(() => text().includes('Activate profile'))
    expect(at).toBe('/tester/learn?next=%2Ftester%2Fapps%2Fpicked-app')
    expect([...host.querySelectorAll('a')].find((a) => a.textContent?.includes('Go to the app you picked'))?.getAttribute('href')).toBe('/tester/apps/picked-app')

    await click(host.querySelector('input[type=checkbox]'))
    await act(async () => {
      const country = host.querySelector('select')!
      country.value = 'JP'
      country.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click([...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Activate profile')))
    await settle(() => scrolledTo.length > 0)
    expect(at).toBe('/tester/apps?highlight=picked-app')
    expect(scrolledTo).toContain('tester-app-picked-app')
  }, 40_000)

  it('keeps the app when someone opens the guide signed out', async () => {
    state.signedIn = false
    await open('/tester/learn?next=%2Ftester%2Fapps%2Fpicked-app', () => at.startsWith('/login'))
    expect(new URLSearchParams(at.split('?')[1]).get('next')).toBe('/tester/learn?next=%2Ftester%2Fapps%2Fpicked-app')
  }, 40_000)

  it('the guide without a picked app points to the list, and ignores any other address', async () => {
    await open('/tester/learn?next=%2F%2Fother.example%2Ftester%2Fapps%2Fx', () => text().includes('Your first points'))
    expect(text()).not.toContain('Go to the app you picked')
    expect([...host.querySelectorAll('a')].filter((a) => a.textContent?.includes('Browse apps')).map((a) => a.getAttribute('href'))).toEqual(['/tester/apps', '/tester/apps'])
  }, 40_000)

  it('writes platform names as people do', async () => {
    state.apps = [{ ...app('picked-app', 'Picked App'), platforms: ['web', 'ios', 'android', 'desktop', 'macos'] }]
    await open('/tester/apps', () => text().includes('Picked App'))
    const tags = [...document.getElementById('tester-app-picked-app')!.querySelectorAll('span.rounded-full')].map((t) => t.textContent)
    expect(tags).toEqual(expect.arrayContaining(['Web', 'iOS', 'Android', 'Desktop', 'macOS']))
    expect(document.getElementById('tester-app-picked-app')!.querySelector('.capitalize')).toBeNull()
  }, 40_000)

  it('says nothing about a picked app on the plain Apps page', async () => {
    await open('/tester/apps', () => text().includes('Picked App'))
    expect(text()).not.toContain('not open for testing')
  }, 40_000)
})
