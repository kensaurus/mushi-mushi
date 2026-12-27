/**
 * @vitest-environment jsdom
 */

/**
 * Five pages painted their empty default while their numbers were being read, or could not be read:
 * "Reporter updates are off", "Choose an app" over the app in the switcher, "0 failed" over a job
 * that failed, "Rewards are off", "Plan: hobby".
 */
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({ failed: false }))
const APP = { project_id: 'p1', id: 'p1', project_name: 'Tally', name: 'Tally' }

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })), supabase: {} }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({
    data: null,
    loading: !s.failed,
    error: s.failed ? 'The server had a problem. (DB_ERROR)' : null,
    errorMessage: s.failed ? 'The server had a problem.' : null,
    errorCode: s.failed ? 'DB_ERROR' : null,
    reload: vi.fn(),
    isValidating: !s.failed,
    lastFetchedAt: null,
  }),
}))
vi.mock('../../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }), useRealtime: () => ({ channelState: 'idle' }) }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../../lib/useSetupStatus', () => ({
  useSetupStatus: () => ({ data: { projects: [APP] }, resolved: true, hasAnyProject: true, error: null, loading: false, activeProject: APP, reload: () => {} }),
}))
vi.mock('../../lib/useEntitlements', () => ({
  useEntitlements: () => ({ has: () => true, planName: 'Studio', loading: false, canEditProject: true, projectRole: 'owner', orgRole: 'owner' }),
}))

import { NotificationsPage } from '../../pages/NotificationsPage'
import { RewardsPage } from '../../pages/RewardsPage'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = async (Page: ComponentType, at: string, failed: boolean) => {
  s.failed = failed
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(Page))))
  return host.querySelector('[data-testid="numbers-unread"]')
}

describe('a page whose numbers were not read', () => {
  it.each([
    ['Answers to reporters', NotificationsPage, '/notifications', 'the reporter updates', /updates are off/i],
    ['Answers to reporters, Setup', NotificationsPage, '/notifications?tab=setup', 'the reporter updates', /updates are off/i],
    ['Thank-you points', RewardsPage, '/rewards', 'the reward numbers', /rewards are off|pick a team|no app picked/i],
  ] as const)('%s says so and never states its empty default', async (_name, Page, at, what, wrong) => {
    const reading = await show(Page as ComponentType, at, false)
    expect(reading?.textContent).toBe(`Reading ${what}…`)
    expect(host.textContent).not.toMatch(wrong)
    const failed = await show(Page as ComponentType, at, true)
    expect(failed?.textContent).toContain(`Could not read ${what}.`)
    expect(failed?.querySelector('button')?.textContent).toBe('Retry')
    expect(host.textContent).not.toMatch(wrong)
  })
})
