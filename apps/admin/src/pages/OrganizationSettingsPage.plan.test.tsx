/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/OrganizationSettingsPage.plan.test.tsx
 * PURPOSE: Team pages must not name two plans for one team.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
          planId: 'pro',
          planDisplayName: 'Studio',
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
          organization: { id: '22222222-2222-4222-8222-222222222222', slug: 'acme', name: 'Acme', plan_id: 'free_cloud' },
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
          planId: 'free_cloud',
          planName: 'Free',
          featureFlags: { teams: false, sso: false },
          gatedRoutes: [],
          isSuperAdmin: false,
          hasProject: true,
        },
      }
    }
    return { ...idle, data: null }
  },
}))

import { OrganizationSettingsPage } from './OrganizationSettingsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORG = '22222222-2222-4222-8222-222222222222'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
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

describe('team plan labels', () => {
  // mushi-report: 9db915d0-769f-4c33-9751-728515022d02
  it('names Studio once when the team plan is Studio, and does not also say Free', () => {
    act(() => {
      root.render(createElement(
        MemoryRouter,
        { initialEntries: [`/team?view=members&org=${ORG}`] },
        createElement(OrganizationSettingsPage),
      ))
    })
    const text = host.textContent ?? ''
    expect(text).toContain('Plan: Studio')
    expect(text).not.toContain("You're on Free")
    const named = text.match(/You're on\s+([^.]*)/)
    if (named) expect(named[1].trim()).toBe('Studio')
  })
})
