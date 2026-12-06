/**
 * @vitest-environment jsdom
 *
 * The first screens a new public user sees (consistency pass, 2026-12-06): sign in, sign up, reset
 * password, the e-mail confirmation, the integrations door and the tester portal. Adoption research:
 * the funnel breaks early, and none of these pages had a render test, so no guard read them.
 *
 * Each renders signed out with the server quiet, and must read: nothing said twice, no raw ids, only
 * the shared status words (lib/comprehension.ts), and at most one solid primary button per section
 * (ADR 0099: one primary per section; a settings page with three forms has three sections).
 */
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/auth', () => {
  const fn = () => vi.fn(async () => ({ error: null }))
  return {
    useAuth: () => ({
      session: null,
      user: null,
      loading: false,
      isPasswordRecovery: true,
      signIn: fn(),
      signInWithMagicLink: fn(),
      signInAsTester: fn(),
      signInWithGitHub: fn(),
      signInWithGoogle: fn(),
      signInWithPasskey: fn(),
      signUp: fn(),
      resetPassword: fn(),
      updatePassword: fn(),
      signOut: fn(),
    }),
  }
})
vi.mock('../lib/authProviders', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useEnabledAuthProviders: () => ({ providers: { google: true, github: true, passkeys: false }, loading: false }),
}))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, data: null })),
  supabase: { auth: { verifyOtp: vi.fn(async () => ({ data: null, error: null })), resend: vi.fn(async () => ({ error: null })) } },
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: null, loading: false, error: null, reload: vi.fn(), isValidating: false, lastFetchedAt: null }),
}))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn(), warn: vi.fn() }) }))

import { comprehensionProblems } from '../lib/comprehension'
import { LoginPage } from './LoginPage'
import { ResetPasswordPage } from './ResetPasswordPage'
import { AuthConfirmPage } from './AuthConfirmPage'
import { PublicIntegrationsPage } from './PublicIntegrationsPage'
import { TesterHomePage } from './tester/TesterHomePage'
import { TesterAppsPage } from './tester/TesterAppsPage'
import { TesterLearnPage } from './tester/TesterLearnPage'
import { TesterSettingsPage } from './tester/TesterSettingsPage'
import { TesterSubmissionsPage } from './tester/TesterSubmissionsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The class only the solid primary button carries (components/ui/forms.tsx BTN_VARIANTS.primary). */
const SOLID = 'bg-(image:--gradient-brand)'

const SCREENS: ReadonlyArray<[string, string, ComponentType]> = [
  ['sign in', '/login', LoginPage],
  ['sign up', '/signup', LoginPage],
  ['reset password', '/reset-password', ResetPasswordPage],
  ['e-mail confirmation', '/auth/confirm?token_hash=abc&type=signup', AuthConfirmPage],
  ['integrations (signed out)', '/integrations', PublicIntegrationsPage],
  ['tester home', '/tester', TesterHomePage],
  ['tester apps', '/tester/apps', TesterAppsPage],
  ['tester learn', '/tester/learn', TesterLearnPage],
  ['tester settings', '/tester/settings', TesterSettingsPage],
  ['tester submissions', '/tester/submissions', TesterSubmissionsPage],
]

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('first screens a new user sees', () => {
  it.each(SCREENS)('%s reads, with at most one solid button per section', async (_name, path, Page) => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Routes, null, createElement(Route, { path: '*', element: createElement(Page) }))))
    })
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect((host.textContent ?? '').trim().length).toBeGreaterThan(20)
    expect(comprehensionProblems(host)).toEqual([])
    const bySection = new Map<Element, string[]>()
    for (const b of host.querySelectorAll('button, a')) {
      if (!(b.getAttribute('class') ?? '').includes(SOLID)) continue
      const section = b.closest('section') ?? host
      bySection.set(section, [...(bySection.get(section) ?? []), b.textContent?.trim() ?? ''])
    }
    for (const labels of bySection.values()) expect(labels.length, `solid buttons in one section: ${labels.join(' | ')}`).toBeLessThanOrEqual(1)
  })
})

// Lead 2026-12-06: the signed-out integrations list must be there without scrolling or an animation:
// every integration is in the page, none hidden (no hidden attribute, no opacity-0, no invisible).
// The page scrolls inside its own <main> (the app shell clips html/body), so a viewport-tall
// screenshot cut it off; a visitor, a crawler and this test read the whole list.
describe('the public integrations list', () => {
  it('renders every integration, none hidden', async () => {
    const { INTEGRATIONS } = await import('../lib/publicIntegrations')
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/integrations'] }, createElement(PublicIntegrationsPage)))
    })
    const items = [...host.querySelectorAll('ul[aria-label="Inbound adapters"] > li, ul[aria-label="Outbound plugins"] > li')]
    expect(items.length).toBe(INTEGRATIONS.length)
    const hidden = items.filter((li) => {
      for (let n: Element | null = li; n && n !== host; n = n.parentElement) {
        const cls = n.getAttribute('class') ?? ''
        if (n.hasAttribute('hidden') || /(^|\s)(opacity-0|invisible|hidden)(\s|$)/.test(cls)) return true
      }
      return false
    })
    expect(hidden).toEqual([])
  })
})
