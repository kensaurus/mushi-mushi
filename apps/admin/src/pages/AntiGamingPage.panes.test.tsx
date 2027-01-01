/** @vitest-environment jsdom */
/**
 * FILE: apps/admin/src/pages/AntiGamingPage.panes.test.tsx
 * PURPOSE: Spam & abuse on a wide window: the devices and the one being read stand side by side, a decision
 *          goes to that device, and Recent events is one press away.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ devices: [] as Array<Record<string, unknown>>, sent: [] as string[], read: [] as Array<string | null>, operator: false, self: null as string | null }))

vi.mock('../lib/useWideBody', async () => {
  const { useRef } = await import('react')
  return { useWideBody: () => [useRef(null), true] }
})
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ has: () => false, isSuperAdmin: h.operator, canEditProject: true }) }))
vi.mock('../lib/projectMushiEnv', () => ({ isMushiSelfProject: (id: string | null) => id === h.self }))
vi.mock('../lib/realtime', () => ({ useRealtime: () => undefined }))
vi.mock('../lib/useNavCounts', () => ({ refreshNavCounts: () => undefined }))
vi.mock('../lib/supabase', () => ({ apiFetch: async (path: string) => { h.sent.push(path); return { ok: true, data: {} } } }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ strip }: { strip?: unknown }) => createElement('header', null, strip as never) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    h.read.push(path)
    const base = { reload: vi.fn(), lastFetchedAt: null, isValidating: false, loading: false, error: null, data: null as unknown }
    if (path?.includes('/stats')) return { ...base, data: { hasAnyProject: true, projectId: 'p1', projectName: 'Shop', trackedDevices: 3, flaggedDevices: 2, crossAccountDevices: 1, totalReports: 20, topPriority: 'cross_account', topPriorityLabel: null, topPriorityTo: null } }
    if (path?.includes('/devices')) return { ...base, data: { devices: h.devices } }
    if (path?.includes('/events')) {
      const e = { project_id: 'p1', reporter_token_hash: 'rk1_aaaabbbbcccc', device_fingerprint: 'fp-b', ip_address: '10.0.0.2', event_type: 'velocity_anomaly', reason: 'Too many in 10 minutes' }
      return { ...base, data: { events: [{ ...e, id: 'e1', created_at: '2026-12-20T10:00:00Z' }, { ...e, id: 'e2', created_at: '2026-12-20T11:00:00Z' }] } }
    }
    return base
  },
}))

import { AntiGamingPage } from './AntiGamingPage'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const device = (id: string, over: Record<string, unknown> = {}) => ({
  id, project_id: 'p1', device_fingerprint: `fp-${id}`, fingerprint_hash: null, reporter_tokens: ['rk1_1111'], ip_addresses: [id === 'c' ? '10.0.0.9' : '10.0.0.2'],
  report_count: 4, distinct_user_count: 1, flagged_as_suspicious: true, cross_account_flagged: false, flag_reason: `Reason ${id}`, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-20T10:00:00Z', ...over,
})

let root: Root
let host: HTMLDivElement
let router: ReturnType<typeof createMemoryRouter>

async function open(at = '/anti-gaming') {
  router = createMemoryRouter([{ path: '/anti-gaming', element: createElement(ToastProvider, null, createElement(AntiGamingPage)) }], { initialEntries: [at] })
  await act(async () => root.render(createElement(RouterProvider, { router })))
}
const press = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => (el as HTMLElement).click()) }
const button = (name: RegExp) => [...document.querySelectorAll('button')].find((b) => name.test(b.getAttribute('aria-label') ?? b.textContent ?? ''))
const key = (k: string) => act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
const pane = () => host.querySelector('[data-testid="device-pane"]')

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined
  h.sent.length = 0
  Object.assign(h, { read: [], operator: false, self: null })
  h.devices = [device('a', { cross_account_flagged: true }), device('b'), device('c')]
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

it('opens the first device beside the list, and moves with a click and with j and k', async () => {
  await open()
  expect(pane()?.getAttribute('data-device')).toBe('a')
  expect(pane()?.textContent).toContain('Cross-account')
  await press(host.querySelector('[data-pane-row="c"] a'))
  expect(pane()?.getAttribute('data-device')).toBe('c')
  await key('k')
  expect(pane()?.getAttribute('data-device')).toBe('b')
  await key('j')
  expect(pane()?.getAttribute('data-device')).toBe('c')
  expect(router.state.location.search).toBe('?device=c')
})

it('sends a decision for the device in the pane', async () => {
  await open('/anti-gaming?device=b')
  await press(button(/^Unflag device$/))
  await press([...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find((b) => b.textContent?.includes('Unflag device')))
  expect(h.sent).toEqual(['/v1/admin/anti-gaming/devices/b/unflag'])
})

it('keeps Recent events at the foot of the list', async () => {
  await open()
  await press(host.querySelector('[data-testid="anti-gaming-events-line"]'))
  expect(pane()).toBeNull()
  expect(host.querySelectorAll('[data-testid="anti-gaming-event"]')).toHaveLength(1)
  expect(host.textContent).toContain('2 times')
  await press(host.querySelector('[data-pane-row="b"] a'))
  expect(pane()?.getAttribute('data-device')).toBe('b')
})

// REGRESSION (2027-01-01): one withheld reward of a tester stood on the Spam page of every app.
it.each([
  ['the operator, on Mushi Mushi\'s own app', true, 'p1', true],
  ['the operator, on another app', true, 'other', false],
  ['anybody else, on Mushi Mushi\'s own app', false, 'p1', false],
])('asks for withheld tester rewards only for %s', async (_who, operator, self, asks) => {
  Object.assign(h, { operator, self })
  await open()
  expect(h.read.some((p) => p?.includes('tester-redemptions'))).toBe(asks)
})

it('opens Recent events from an old link', async () => {
  await open('/anti-gaming?tab=events')
  expect(host.querySelector('#anti-gaming-events')).not.toBeNull()
  expect(pane()).toBeNull()
})

it('groups by address, folds a group, and unfolds it when j walks into it', async () => {
  await open()
  await press([...host.querySelectorAll('[aria-label="Group devices by"] button, [aria-label="Group devices by"] [role="radio"]')].find((b) => b.textContent === 'IP'))
  const heading = () => [...host.querySelectorAll<HTMLElement>('h3 button')].find((b) => b.textContent?.includes('10.0.0.9'))
  await press(heading())
  expect(host.querySelector('[data-pane-row="c"]')).toBeNull()
  await key('j')
  await key('j')
  expect(pane()?.getAttribute('data-device')).toBe('c')
  expect(heading()?.getAttribute('aria-expanded')).toBe('true')
})
