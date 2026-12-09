/**
 * FILE: apps/admin/src/lib/selectedTeamPlanSurfaces.test.tsx
 * PURPOSE: The header plan badge and the Team page name the selected
 *          team's entitlement, not the team listed first.
 *
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const FREE = '11111111-1111-4111-8111-111111111111'
const STUDIO = '22222222-2222-4222-8222-222222222222'

vi.mock('./track', () => ({ trackSelf: () => {} }))
vi.mock('./realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('./auth', () => ({ useAuth: () => ({ user: { id: 'user-self' } }) }))
vi.mock('./useCreateOrganization', () => ({ useCreateOrganization: () => ({ create: vi.fn(), creating: false }) }))

vi.mock('./usePageData', () => ({
  usePageData: (path: string | null) => {
    const idle = {
      loading: false,
      error: null,
      errorCode: null,
      errorMessage: null,
      requestId: null,
      errorEndpoint: null,
      isValidating: false,
      lastFetchedAt: '2026-12-09T00:00:00Z',
      reload: () => {},
    }
    if (!path) return { ...idle, data: null }
    if (path.includes('/entitlements')) {
      return {
        ...idle,
        data: {
          planId: 'pro',
          planName: 'Studio',
          organizationId: STUDIO,
          featureFlags: { teams: true },
          gatedRoutes: [],
          isSuperAdmin: false,
          hasProject: true,
        },
      }
    }
    if (path.includes('/members/stats')) {
      return {
        ...idle,
        data: {
          memberCount: 1,
          pendingInvites: 0,
          seatLimit: 1,
          seatsUsed: 1,
          seatsRemaining: 0,
          inactiveCount: 0,
          activeLast7d: 1,
          expiringSoonInvites: 0,
          atSeatCap: false,
          planId: 'free_cloud',
          planDisplayName: 'Free',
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
          organization: { id: STUDIO, slug: 'acme', name: 'Acme', plan_id: 'free_cloud' },
          currentUserRole: 'owner',
          invitations: [],
          members: [{
            user_id: 'user-self',
            email: 'ada@example.com',
            role: 'owner',
            invited_by: null,
            created_at: '2026-01-01T00:00:00Z',
            last_active_at: '2026-12-01T00:00:00Z',
            joined_via: 'founding_owner',
          }],
        },
      }
    }
    if (path === '/v1/org') {
      return {
        ...idle,
        data: {
          organizations: [
            { id: FREE, slug: 'personal', name: 'Personal', plan_id: 'free_cloud', role: 'owner' },
            { id: STUDIO, slug: 'acme', name: 'Acme', plan_id: 'free_cloud', role: 'owner' },
          ],
        },
      }
    }
    return { ...idle, data: null }
  },
}))

import { OrgSwitcher } from '../components/OrgSwitcher'
import { OrganizationSettingsPage } from '../pages/OrganizationSettingsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  window.localStorage.clear()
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

describe('selected team plan on the header and Team', () => {
  // mushi-report: 9db915d0-769f-4c33-9751-728515022d02
  it('shows Studio in the header badge and on Team when a Free team is listed first', async () => {
    await act(async () => {
      root.render(createElement(
        MemoryRouter,
        { initialEntries: [`/team?org=${STUDIO}`] },
        createElement('div', null, createElement(OrgSwitcher), createElement(OrganizationSettingsPage)),
      ))
    })
    const badge = host.querySelector('button[aria-haspopup="listbox"] [data-tone]')
    expect(badge?.textContent).toBe('Studio')
    expect(host.textContent).toContain('Plan: Studio')
  })
})
