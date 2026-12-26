/**
 * @vitest-environment jsdom
 */

/**
 * Console audit 2026-11-21, Team → Single sign-on on a plan without SSO: a
 * status banner with "View plans", an "SSO SNAPSHOT" of four zero tiles
 * ("GoTrue registration state") and the upgrade panel with a second "View
 * plans". A locked plan now shows the upgrade panel alone.
 *
 * With the plan: one sentence, the providers, the form behind its button, the domains.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ unlocked: true, stats: null as unknown, statsError: null as string | null, configs: [] as unknown[], reloadStats: vi.fn(), apiFetch: vi.fn(async (): Promise<unknown> => ({ ok: true })) }))

vi.mock('../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string) => {
    const base = { reload: vi.fn(), lastFetchedAt: null, isValidating: false, loading: false, error: null }
    if (path === '/v1/admin/sso/stats') return { ...base, data: mocks.stats, error: mocks.statsError, reload: mocks.reloadStats }
    if (path === '/v1/admin/sso') return { ...base, data: { configs: mocks.configs } }
    return { ...base, data: { canManage: true, domains: [] } }
  },
}))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ has: () => mocks.unlocked, loading: false, planName: 'Studio', canEditProject: true }),
}))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../components/billing/UpgradePrompt', () => ({
  UpgradePrompt: () => createElement('div', { 'data-testid': 'upgrade-prompt' }, 'Locked on your current plan'),
}))

import type { SsoStats } from '../components/sso/types'
import { ssoSentence } from '../components/sso/SsoStatus'
import { ownEntityId, SsoPage } from './SsoPage'

const STATS = {
  hasAnyProject: true, projectId: 'p1', projectName: 'Shop', ssoEntitlement: true, planId: 'enterprise', planDisplayName: 'Enterprise',
  totalConfigs: 0, registeredCount: 0, pendingCount: 0, failedCount: 0, manualRequiredCount: 0, disabledCount: 0, activeCount: 0, domainCount: 0,
  lastRegisteredAt: null, defaultAcsUrl: 'https://auth.shop.test/auth/v1/sso/saml/acs', latestFailure: null, latestProviderName: null,
  topPriority: 'no_providers', topPriorityLabel: null, topPriorityTo: null,
} satisfies SsoStats
const okta = (over: object = {}) => ({
  id: 'c1', provider_type: 'saml', provider_name: 'Okta', metadata_url: null, entity_id: 'https://idp.shop.test/okta', acs_url: 'https://auth.shop.test/auth/v1/sso/saml/acs',
  is_active: true, sso_provider_id: 'sso-1', registration_status: 'registered', registration_error: null, registered_at: null, domains: ['shop.test'], ...over,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(mocks, { unlocked: true, stats: STATS, statsError: null, configs: [] })
  mocks.reloadStats.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render() {
  act(() => root.render(createElement(MemoryRouter, null, createElement(SsoPage))))
}
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

describe('SsoPage', () => {
  it('shows only the upgrade panel on a plan without single sign-on', () => {
    mocks.unlocked = false
    render()
    expect(host.querySelector('[data-testid="upgrade-prompt"]')).not.toBeNull()
    expect(host.textContent).not.toMatch(/Identity providers|Sign-in domains|Developer details/)
  })

  // Screens check r8: an empty default before the read answers says "no app".
  it('says that it is reading, and a failed read is not "no app" or "no providers"', () => {
    mocks.stats = null
    render()
    expect(host.textContent).toContain('Reading how single sign-on stands')
    mocks.statsError = 'offline'
    render()
    expect(host.textContent).toContain('Could not read how single sign-on stands.')
    act(() => button('Retry')!.click())
    expect(mocks.reloadStats).toHaveBeenCalled()
  })

  it('with nothing set up: one way in, and the form only after it', () => {
    render()
    expect(host.textContent).toContain('everybody signs in with email and password')
    expect(host.querySelector('[data-testid="sso-status"]')).toBeNull()
    expect(host.textContent).not.toContain('Metadata URL')
    act(() => button('Add a provider')!.click())
    expect(host.textContent).toContain('Metadata URL')
    // Some providers want the reply URL before they give out their metadata.
    expect(host.textContent).toContain('https://auth.shop.test/auth/v1/sso/saml/acs')
    expect(button('Add a provider')).toBeUndefined()
    act(() => button('Close')!.click())
    expect(host.textContent).not.toContain('Metadata URL')
  })

  it('a registered provider keeps the two values to paste into it; a failed one shows why at once', () => {
    mocks.configs = [okta()]
    render()
    expect(host.querySelector('[data-testid="sso-paste"]')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="list-row-toggle"]')!.click())
    expect(host.querySelector('[data-testid="sso-paste"]')!.textContent).toMatch(/ACS URL \(Reply URL\).*\/sso\/saml\/acs.*Audience \/ Entity ID to paste into Okta.*https:\/\/auth\.shop\.test\/auth\/v1\/sso\/saml\/metadata/)
    // The provider's own id is not what it needs from us.
    expect(host.textContent).not.toContain('https://idp.shop.test/okta')
    act(() => root.render(null))
    mocks.configs = [okta({ registration_status: 'failed', registration_error: 'The metadata address answered 404.' })]
    render()
    expect(host.textContent).toContain('The metadata address answered 404.')
    expect(host.querySelector('[data-testid="sso-paste"]')).toBeNull()
  })
})

describe('the Entity ID to paste into the identity provider', () => {
  it('is ours right after registering too, never the one the provider has', async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: true, data: { id: 'c1', providerId: 'p1', status: 'registered', acsUrl: STATS.defaultAcsUrl, entityId: 'http://www.idp.example/own-id' } })
    render()
    act(() => button('Add a provider')!.click())
    const type = (placeholder: string, value: string) => act(() => {
      const input = host.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    type('e.g. Okta', 'Okta')
    type('Required', 'https://idp.example/metadata')
    await act(async () => button('Add provider')!.click())
    expect(host.querySelector('[data-testid="sso-paste"]')!.textContent).toContain('https://auth.shop.test/auth/v1/sso/saml/metadata')
    expect(host.textContent).not.toContain('own-id')
  })

  it('is left out when the reply URL is not known', () => {
    expect(ownEntityId(null)).toBeNull()
    expect(ownEntityId('https://auth.acme.example/other')).toBeNull()
  })
})

describe('ssoSentence', () => {
  it('names the worst first, and nothing when nothing is set up', () => {
    expect(ssoSentence(STATS)).toBeNull()
    expect(ssoSentence({ ...STATS, failedCount: 1, latestProviderName: 'Okta', manualRequiredCount: 1 })).toEqual({ tone: 'danger', text: 'Okta could not be registered.' })
    expect(ssoSentence({ ...STATS, manualRequiredCount: 1, unverifiedDomainCount: 2 })?.text).toBe('1 provider is not in use yet.')
    expect(ssoSentence({ ...STATS, registeredCount: 1, unverifiedDomainCount: 1 })?.text).toBe('1 sign-in domain is not proven yet, so it does not lead to your provider.')
    expect(ssoSentence({ ...STATS, registeredCount: 1 })?.tone).toBe('ok')
  })
})
