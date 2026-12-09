/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/OrganizationSettingsPage.plan.test.tsx
 * PURPOSE: Team overview, members, SSO and compliance name one plan per team.
 *
 * The active app belongs to a different team (Builder). The selected team's
 * entitlements decide the name and the lock together. A stored plan id cannot
 * override that flag.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ORG = '22222222-2222-4222-8222-222222222222'
const OTHER = '99999999-9999-4999-8999-999999999999'

const scenario = vi.hoisted(() => ({
  planId: 'pro',
  planName: 'Studio',
  organizationId: '22222222-2222-4222-8222-222222222222',
  hasProject: true,
  teams: true,
  sso: false,
  soc2: false,
  storedPlanId: 'hobby',
  storedName: 'Hobby',
}))

vi.mock('../lib/track', () => ({ trackSelf: () => {} }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { id: 'user-self' } }) }))

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const idle = {
      loading: false,
      error: null,
      errorCode: null,
      errorMessage: null,
      requestId: null,
      errorEndpoint: null,
      isValidating: false,
      lastFetchedAt: '2026-12-02T00:00:00Z',
      reload: () => {},
    }
    if (!path) return { ...idle, data: null }
    if (path.includes('/members/stats')) {
      return {
        ...idle,
        data: {
          memberCount: 2,
          pendingInvites: 0,
          seatLimit: 5,
          seatsUsed: 2,
          seatsRemaining: 3,
          inactiveCount: 0,
          activeLast7d: 2,
          expiringSoonInvites: 0,
          atSeatCap: false,
          planId: scenario.storedPlanId,
          planDisplayName: scenario.storedName,
          currentUserRole: 'owner',
          canManage: true,
          organizationName: 'Acme',
        },
      }
    }
    if (path.includes('/members')) {
      return {
        ...idle,
        data: {
          organization: { id: ORG, slug: 'acme', name: 'Acme', plan_id: scenario.storedPlanId },
          currentUserRole: 'owner',
          invitations: [],
          members: [],
        },
      }
    }
    if (path.includes('/entitlements')) {
      return {
        ...idle,
        data: {
          planId: scenario.planId,
          planName: scenario.planName,
          organizationId: scenario.organizationId,
          featureFlags: { teams: scenario.teams, sso: scenario.sso, soc2: scenario.soc2 },
          gatedRoutes: [],
          isSuperAdmin: false,
          hasProject: scenario.hasProject,
        },
      }
    }
    if (path.includes('/billing')) {
      return {
        ...idle,
        data: {
          projects: [{
            project_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            organization_id: OTHER,
            project_name: 'Other app',
            plan: 'indie',
            tier: {
              id: 'indie',
              display_name: 'Builder',
              monthly_price_usd: 20,
              included_reports_per_month: 1000,
              overage_unit_amount_decimal: null,
              retention_days: 30,
              seat_limit: 1,
              feature_flags: { teams: true, sso: true, soc2: true },
            },
            subscription: null,
            usage: { reports: 0 },
            limit_reports: 1000,
            over_quota: false,
            billing_mode: 'stripe',
          }],
          plans: [
            { id: 'pro', display_name: 'Studio', position: 2, monthly_price_usd: 79, active: true, feature_flags: { teams: true } },
            { id: 'enterprise', display_name: 'Enterprise', position: 3, monthly_price_usd: 0, active: true, feature_flags: { teams: true, sso: true, soc2: true } },
          ],
        },
      }
    }
    return { ...idle, data: null }
  },
}))

import { OrganizationSettingsPage } from './OrganizationSettingsPage'
import { SsoPage } from './SsoPage'
import { PageHubView } from '../components/PageHubView'
import { TEAM_HUB } from '../lib/pageHubs'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

function resetScenario() {
  scenario.planId = 'pro'
  scenario.planName = 'Studio'
  scenario.organizationId = ORG
  scenario.hasProject = true
  scenario.teams = true
  scenario.sso = false
  scenario.soc2 = false
  scenario.storedPlanId = 'hobby'
  scenario.storedName = 'Hobby'
}

beforeEach(() => {
  resetScenario()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() { return false },
  }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function renderAt(path: string, node: ReturnType<typeof createElement>) {
  act(() => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, node))
  })
}

describe('team plan on the four reported views', () => {
  // mushi-report: 9db915d0-769f-4c33-9751-728515022d02
  it('team overview names the selected team, including a team with no project', () => {
    scenario.hasProject = false
    scenario.storedPlanId = 'free_cloud'
    scenario.storedName = 'Free'
    renderAt(`/team?view=members&org=${ORG}`, createElement(OrganizationSettingsPage))
    const text = host.textContent ?? ''
    expect(text).toContain('Plan: Studio')
    expect(text).not.toContain('Plan: Free')
    expect(text).not.toContain('Plan: Builder')
    expect(text).not.toContain("You're on")
  })

  it('members shows an upgrade notice only when the selected team lacks Teams', () => {
    scenario.teams = false
    scenario.planId = 'free_cloud'
    scenario.planName = 'Free'
    scenario.storedPlanId = 'pro'
    scenario.storedName = 'Studio'
    renderAt(`/team?view=members&org=${ORG}`, createElement(OrganizationSettingsPage))
    let text = host.textContent ?? ''
    expect(text).toContain('Plan: Free')
    expect(text).toContain("You're on Free")
    expect(host.querySelector('[aria-label="teams requires a plan upgrade"]')).not.toBeNull()
    expect(text).not.toContain('Plan: Studio')
    expect(text).not.toContain('Plan: Builder')
    expect(text).not.toContain("You're on Studio")
    expect(text).not.toContain("You're on Builder")

    act(() => root.unmount())
    root = createRoot(host)
    scenario.teams = true
    scenario.planId = 'free_cloud'
    scenario.planName = 'Free'
    scenario.storedPlanId = 'hobby'
    scenario.storedName = 'Hobby'
    renderAt(`/team?view=members&org=${ORG}`, createElement(OrganizationSettingsPage))
    text = host.textContent ?? ''
    expect(text).toContain('Plan: Free')
    expect(host.querySelector('[aria-label="teams requires a plan upgrade"]')).toBeNull()
    expect(text).not.toContain("You're on")
  })

  it('SSO names the selected team, not the active app in another team', () => {
    scenario.sso = false
    scenario.planId = 'free_cloud'
    scenario.planName = 'Free'
    renderAt(`/team?view=sso&org=${ORG}`, createElement(SsoPage))
    let text = host.textContent ?? ''
    expect(text).toContain("You're on Free")
    expect(text).not.toContain("You're on Builder")
    expect(text).not.toContain("You're on Studio")

    act(() => root.unmount())
    root = createRoot(host)
    scenario.sso = true
    scenario.planName = 'Studio'
    scenario.planId = 'pro'
    renderAt(`/team?view=sso&org=${ORG}`, createElement(SsoPage))
    text = host.textContent ?? ''
    expect(text).not.toContain("You're on")
    expect(text).not.toContain('Builder')
  })

  it('compliance names the selected team, not the active app in another team', () => {
    scenario.soc2 = false
    scenario.planId = 'free_cloud'
    scenario.planName = 'Free'
    const render = Object.fromEntries(TEAM_HUB.views.map((v) => [v.id, () => createElement('p', null, `${v.label} content`)]))
    renderAt(`/team?view=compliance&org=${ORG}`, createElement(PageHubView, { hub: TEAM_HUB, render }))
    let text = host.textContent ?? ''
    expect(text).toContain('Compliance is available on Enterprise')
    expect(text).toContain('You are on Free.')
    expect(text).not.toContain('You are on Builder')
    expect(text).not.toContain('Compliance content')

    act(() => root.unmount())
    root = createRoot(host)
    scenario.soc2 = true
    renderAt(`/team?view=compliance&org=${ORG}`, createElement(PageHubView, { hub: TEAM_HUB, render }))
    text = host.textContent ?? ''
    expect(host.querySelector('[data-testid="locked-hub-view"]')).toBeNull()
    expect(text).toContain('Compliance content')
    expect(text).not.toContain('You are on')
  })
})
