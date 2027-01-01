/**
 * @vitest-environment jsdom
 *
 * The app switcher keeps the overlay rules (lib/overlayRules.ts, owner 2026-12-06): one plain
 * surface with no box and no scroll inside it, All apps on top, one row per app with at most one
 * exception (Needs you, then an SDK problem; a healthy app says nothing), a search once there
 * are more than 6 apps,
 * and Esc gives focus back to the chip. The old rows stacked reports, setup, bottleneck, trend
 * and an SDK chip under each name, inside an inner scroller.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const setup = vi.hoisted(() => ({ value: null as unknown }))

vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => setup.value }))
vi.mock('../lib/useProjectSnapshots', () => ({ useProjectSnapshots: () => ({ byId: new Map(), projects: [] }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: null, loading: false, error: null, isValidating: false, reload: () => {} }),
}))
vi.mock('../lib/useCreateProject', () => ({
  PLAN_APP_LIMIT_TITLE: 'Plan limit',
  PLANS_HREF: '/billing',
  // Creating calls back with the app and its one-time key, as the server answers (projects-crud).
  useCreateProject: (opts: { onCreated?: (p: unknown) => void }) => ({
    create: vi.fn(async (name: string) => opts.onCreated?.({ id: 'new-app', slug: 'new-app', name, apiKey: 'test-key-for-the-reveal-panel', keyPrefix: 'test-key-for', apiKeyId: 'k1' })),
    creating: false,
    error: null,
  }),
}))
vi.mock('../lib/projectGroups', () => ({
  useProjectGroups: () => ({ data: { groups: [] } }),
  readActiveGroup: () => null,
  writeActiveGroup: () => {},
}))
vi.mock('../lib/toast', () => ({ useToast: () => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }) }))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: false })),
  invalidateApiCache: vi.fn(),
}))
vi.mock('./ProjectFavicon', () => ({ ProjectFavicon: () => null }))

import { ProjectSwitcher } from './ProjectSwitcher'
import { forgetNeeds, publishNeeds } from '../lib/needsYouStore'
import { overlayProblems } from '../lib/overlayRules'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const uuid = (n: number) => `${String(n).padStart(8, '0')}-cf2b-4841-bb38-08141e1ebe77`
/** An app whose SDK checked in a minute ago (healthy), unless `connected` is false. */
function app(n: number, connected = true) {
  const steps = connected
    ? [{ id: 'sdk_installed', complete: true, diagnostic: { last_sdk_seen_at: new Date(Date.now() - 60_000).toISOString() } }]
    : []
  return { project_id: uuid(n), project_name: `app-${n}`, project_slug: `app-${n}`, report_count: 3, required_complete: 2, required_total: 4, steps }
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  forgetNeeds()
  window.localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function open(apps: number, unconnected: readonly number[] = [], demo?: number) {
  const projects = Array.from({ length: apps }, (_, i) => app(i + 1, !unconnected.includes(i + 1)))
  if (demo) Object.assign(projects[demo - 1]!, { project_name: 'Mushi demo (sample data)', project_slug: 'mushi-demo' })
  setup.value = { loading: false, error: null, reload: vi.fn(), data: { projects, admin_endpoint_host: null } }
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [`/reports?project=${uuid(1)}`] }, createElement(ProjectSwitcher)))
  })
  const chip = host.querySelector('[data-testid="project-switcher-chip"]') as HTMLButtonElement
  await act(async () => chip.click())
  const panel = host.querySelector('[data-testid="project-switcher-panel"]') as HTMLElement
  return { chip, panel }
}

describe('app switcher overlay', () => {
  it('keeps the overlay rules: one surface, no box or scroll inside, at most 360 px', async () => {
    const { panel } = await open(8)
    expect(panel).not.toBeNull()
    expect(overlayProblems(panel)).toEqual([])
  })

  it('puts All apps first, one row per app, and is quiet for a healthy app', async () => {
    const { panel } = await open(3)
    expect(panel.querySelector('[role="option"]')?.getAttribute('data-testid')).toBe('project-switcher-all-apps')
    const rows = panel.querySelectorAll('[data-testid="project-switcher-row"]')
    expect(rows).toHaveLength(3)
    // Lead 2026-12-06 (sieve): "Working" on every healthy row was noise; only exceptions show.
    expect(panel.querySelectorAll('[data-testid="project-switcher-status"]')).toHaveLength(0)
    expect(panel.textContent).not.toMatch(/Working|reports ·|setup/)
  })

  it('shows one exception per row: Needs you on the open app first, then an SDK that is not connected', async () => {
    // The same things the menu lists for the open app.
    publishNeeds(uuid(1), { needs: ['a', 'b', 'c'].map((id) => ({ id, count: null, words: id, to: '/fixes' })), unread: false, partial: false, securityOpen: 0 })
    const { panel } = await open(3, [1, 2])
    const rows = [...panel.querySelectorAll('[data-testid="project-switcher-row"]')]
    const status = (r: Element) => [...r.querySelectorAll('[data-testid="project-switcher-status"]')].map((x) => x.textContent)
    expect(status(rows[0]!)).toEqual(['3 need you'])
    expect(status(rows[1]!)).toEqual(['SDK not connected'])
    expect(status(rows[2]!)).toEqual([])
  })

  // Owner 2026-12-30: "what is the mushi-demo about?" It stood among the owner's apps with a warning.
  it('leaves the public demo out of your apps and their count, unless it is the one you look at', async () => {
    const names = (panel: HTMLElement) => [...panel.querySelectorAll('[data-testid="project-switcher-row"]')].map((r) => r.querySelector('.truncate')!.textContent)
    let { panel } = await open(3, [2], 2)
    expect(names(panel)).toEqual(['app-1', 'app-3'])
    expect(panel.querySelector('[data-testid="project-switcher-all-apps"]')!.textContent).toContain('2 apps')
    act(() => root.unmount())
    root = createRoot(host)
    ;({ panel } = await open(3, [], 1))
    expect(names(panel)).toEqual(['Mushi demo (sample data)', 'app-2', 'app-3'])
  })

  it('offers a search from 7 apps, not at 6, and it filters the rows', async () => {
    let { panel } = await open(6)
    expect(panel.querySelector('[data-testid="project-switcher-search"]')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    ;({ panel } = await open(7))
    const search = panel.querySelector('[data-testid="project-switcher-search"]') as HTMLInputElement
    expect(search).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(search, 'app-7')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect([...panel.querySelectorAll('[data-testid="project-switcher-row"]')].map((r) => r.textContent)).toEqual(['app-7'])
  })

  // UW-6 / J8c (user-walk 2026-12-06): "New app" here dropped the minted key; it read "Never used" forever.
  it("shows the new app's key in full, once, after New app", async () => {
    const { panel } = await open(2)
    const newApp = [...panel.querySelectorAll('button')].find((b) => b.textContent?.includes('New app'))!
    await act(async () => newApp.click())
    const input = host.querySelector<HTMLInputElement>('input[aria-label="New app name"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'lazycow')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input.form!.requestSubmit())
    const success = document.querySelector('[data-testid="project-created-success"]')
    expect(success).not.toBeNull()
    expect(success!.textContent).toContain('test-key-for-the-reveal-panel')
  })

  it('closes on Esc and gives focus back to the chip', async () => {
    const { chip } = await open(2)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('[data-testid="project-switcher-panel"]')).toBeNull()
    expect(document.activeElement).toBe(chip)
  })
})
