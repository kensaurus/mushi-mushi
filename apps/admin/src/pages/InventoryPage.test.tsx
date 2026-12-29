/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/InventoryPage.test.tsx
 * PURPOSE: User stories. With no map: one step and nothing else (console journeys 2026-10-27). With one:
 *          the sentence, the stories worst first beside the one being read, all actions and the code checks
 *          the same way. An action's state is the one the checks worked out, never the map file's claim
 *          (2026-12-24: a broken action was green on the page map). Old `?tab=` links keep working, and
 *          `?action=`, which bug reports link to, opens its action.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const none = { runs: [], findings: [] }
const mocks = vi.hoisted(() => ({
  inventory: null as unknown,
  tree: { tree: [] } as unknown,
  treeLoading: false,
  findings: null as unknown,
  proposals: { proposals: [] } as unknown,
  probes: { runs: [] } as unknown,
  errors: {} as Record<string, string>,
  canEdit: true,
  wide: true,
  fetch: vi.fn(async (_path: string, _init?: RequestInit) => ({ ok: true, data: {} })),
}))

vi.mock('../lib/supabase', () => ({ apiFetch: mocks.fetch }))
vi.mock('../lib/track', () => ({ trackSelf: vi.fn(), trackAdHoc: vi.fn() }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const part = path?.replace('/v1/admin/inventory/p1', '')
    const error = part !== undefined ? (mocks.errors[part] ?? null) : null
    const data = error ? null
      : part === '' ? mocks.inventory
      : part === '/user-stories' ? mocks.tree
      : part === '/findings' ? mocks.findings
      : part === '/proposals' ? mocks.proposals
      : part?.startsWith('/synthetic/') ? mocks.probes
      : null
    if (mocks.treeLoading && part === '/user-stories') return { reload: vi.fn(), lastFetchedAt: null, isValidating: true, loading: true, error: null, data: null }
    return { reload: vi.fn(), lastFetchedAt: null, isValidating: false, loading: false, error, data }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: null, data: null, loading: false }) }))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ has: () => true, loading: false, planName: 'pro', isSuperAdmin: false, canEditProject: mocks.canEdit }),
}))
vi.mock('../lib/useWideBody', async () => {
  const { useRef } = await import('react')
  return { useWideBody: () => [useRef(null), mocks.wide] }
})
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => undefined }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ strip }: { strip?: unknown }) => createElement('header', null, strip as never) }))
vi.mock('../components/inventory/DiscoveryTab', () => ({
  DiscoveryTab: () => createElement('div', { 'data-testid': 'discovery-tab' }),
}))
vi.mock('../components/inventory/MapFilePanel', () => ({
  MapFilePanel: ({ saved }: { saved: string | null }) => createElement('div', { 'data-testid': 'map-file' }, saved),
}))

import { InventoryPage, inventorySentence } from './InventoryPage'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let address = ''
const Address = () => {
  const { pathname, search } = useLocation()
  address = pathname + search
  return null
}

const PARSED = {
  app: { id: 'shop' },
  user_stories: [{ id: 'buy', title: 'Buy without an account' }, { id: 'find', title: 'Find a product' }],
  pages: [
    { id: 'home', path: '/home', user_story: 'find', elements: [{ id: 'search', type: 'input', action: 'Search', status: 'verified' }] },
    { id: 'checkout', path: '/checkout', user_story: 'buy', elements: [{ id: 'pay', type: 'button', action: 'Pay', status: 'verified', verified_by: [{ file: 'pay.spec.ts', name: 'pays an order' }] }, { id: 'coupon', type: 'input', action: 'Apply coupon', status: 'verified' }] },
  ],
}
const MAP = { snapshot: { id: 'inv1', raw_yaml: 'schema_version: 2', parsed: PARSED }, summary: { total: 3, verified: 2, regressed: 1, stub: 0 } }
const TREE = {
  tree: [
    { id: 's1', label: 'find', actions: [{ id: 'n1', label: 'shop/home/search#input', status: 'verified' }] },
    { id: 's2', label: 'buy', actions: [{ id: 'n3', label: 'shop/checkout/coupon#input', status: 'verified' }, { id: 'n2', label: 'shop/checkout/pay#button', status: 'regressed' }] },
  ],
}
const CHECKS = {
  runs: [{ id: 'g1', gate: 'api_contract', status: 'fail' }, { id: 'g2', gate: 'crawl', status: 'warn' }, { id: 'g3', gate: 'code_health', status: 'warn' }],
  findings: [
    { id: 'f0', gate_run_id: 'g2', severity: 'info', message: 'On the page, not in the map', file_path: '/home' },
    { id: 'f1', gate_run_id: 'g1', severity: 'error', message: 'The answer has no order number', file_path: 'src/pay.ts', line: 4, node_id: 'n2' },
    { id: 'f2', gate_run_id: 'g1', severity: 'error', message: 'Accepted before', allowlisted: true },
    { id: 'f3', gate_run_id: 'g3', severity: 'warn', message: 'A large file' },
  ],
}

beforeEach(() => {
  mocks.inventory = MAP
  mocks.tree = TREE
  mocks.treeLoading = false
  mocks.findings = none
  mocks.proposals = { proposals: [] }
  mocks.probes = { runs: [] }
  mocks.errors = {}
  mocks.canEdit = true
  mocks.wide = true
  mocks.fetch.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(url = '/inventory') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ToastProvider, null, createElement(InventoryPage), createElement(Address))))
  })
}
const one = (id: string) => host.querySelector(`[data-testid="${id}"]`)
const rows = (id: string) => [...host.querySelectorAll(`[data-testid="${id}"]`)].map((r) => r.textContent ?? '')
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
const press = (el: Element | undefined | null) => act(async () => (el as HTMLElement).click())

describe('with no map', () => {
  beforeEach(() => {
    mocks.inventory = { snapshot: null, summary: null }
    mocks.tree = { tree: [] }
  })

  it('opens on one "Map my live site" step under the views, and nothing else (no SDK change needed)', async () => {
    mocks.findings = { runs: [], findings: [{ id: 'f1', message: 'x', severity: 'warn', node_id: null }] }
    await render()
    const step = one('inventory-first-step')
    expect(step?.textContent).toContain('Map my live site')
    expect(step?.querySelector('a[href="/inventory?tab=discovery&map=1#map-live"]')).not.toBeNull()
    expect(one('inventory-status')).toBeNull()
    // The views stand from the first paint: with them gone again here, the page would jump by their line.
    expect(host.querySelector('[aria-label="Inventory sections"]')).not.toBeNull()
    expect(host.textContent).not.toContain('Check every action')
  })

  it.each([
    ['tree', 'No actions yet'],
    ['gates', 'No code checks yet'],
  ])('leads to the same step on ?tab=%s, never an empty frame', async (tab, title) => {
    await render(`/inventory?tab=${tab}`)
    const step = one('inventory-first-step')
    expect(step?.textContent).toContain(title)
    expect(step?.querySelector('a[href="/inventory?tab=discovery&map=1#map-live"]')?.textContent).toContain('Map my live site')
    expect(host.textContent).not.toContain('Crawl the app')
  })

  it('points at a waiting draft instead of saying there are no stories', async () => {
    mocks.proposals = { proposals: [{ id: 'd1', status: 'draft' }, { id: 'd0', status: 'discarded' }] }
    await render()
    const step = one('inventory-first-step')
    expect(step?.textContent).toContain('Your user stories are drafted')
    expect(step?.querySelector('a[href="/inventory?tab=discovery"]')).not.toBeNull()
    expect(host.textContent).not.toContain('No user stories yet')
  })

  it('keeps the links to Discovery and the map file working', async () => {
    await render('/inventory?tab=discovery')
    expect(one('discovery-tab')).not.toBeNull()
    expect(one('inventory-first-step')).toBeNull()
  })
})

describe('the stories', () => {
  it('lead with the sentence, then the stories worst first; the first broken action stands open', async () => {
    mocks.findings = CHECKS
    await render()
    expect(one('inventory-status')?.textContent).toContain('1 of 3 actions is broken.')
    expect(one('inventory-states')?.textContent).toBe('1 stopped working2 proven by a test')
    // One mark per action, the worst first.
    expect(one('inventory-story-row')?.querySelector('[data-testid="state-marks"] [role="img"]')?.getAttribute('aria-label')).toBe('Actions of Buy without an account: 1 Stopped working, 1 Proven by a test')
    expect(rows('inventory-story-row')[0]).toContain('Buy without an account')
    expect(one('inventory-story')?.textContent).toContain('Buy without an account')
    const open = one('inventory-action')?.textContent ?? ''
    // The file says it works and names a test; the checks say it stopped.
    expect(open).toContain('Your map file says: Proven by a test. The checks say: Stopped working.')
    expect(open).toContain('pays an order')
    expect(open).toContain('The answer has no order number')
  })

  it('name the sections in plain words', async () => {
    await render()
    const tabs = [...host.querySelectorAll('[aria-label="Inventory sections"] [role="tab"]')].map((t) => t.textContent)
    expect(tabs).toEqual(['Stories', 'All actions', 'Code checks', 'Discovery', 'Map file'])
  })

  it('check one story or crawl its pages', async () => {
    await render()
    await press(button('Check this story'))
    await press(button('Crawl its pages'))
    await press(button('Check every action'))
    expect(mocks.fetch.mock.calls.map(([path, init]) => [path, init?.body])).toEqual([
      ['/v1/admin/inventory/p1/gates/run', '{"story_node_id":"s2"}'],
      ['/v1/admin/inventory/p1/reconcile', '{"story_node_id":"s2"}'],
      ['/v1/admin/inventory/p1/gates/run', '{}'],
    ])
  })

  it('say at once that the checks run, then how they ended or why they did not', async () => {
    let end: (answer: { ok: boolean; data: object; error?: { code: string; message: string } }) => void = () => {}
    mocks.fetch.mockImplementationOnce(() => new Promise((resolve) => { end = resolve }))
    await render()
    await press(button('Check every action'))
    const line = () => one('inventory-check-run')!.textContent
    expect(line()).toContain('Checking the code now.')
    expect((button('Check every action') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => end({ ok: true, data: { overall: 'fail' } }))
    expect(line()).toContain('The checks found problems.')
    mocks.fetch.mockResolvedValueOnce({ ok: false, data: {}, error: { code: 'X', message: 'No repo is connected.' } } as never)
    await press(button('Check every action'))
    expect(line()).toContain('The checks did not run. No repo is connected.')
  })

  it('follow a crawl to its end, or say that it has not answered', async () => {
    vi.useFakeTimers()
    try {
      mocks.findings = CHECKS
      await render()
      await press(button('Crawl the app'))
      const line = () => one('inventory-crawl-run')!.textContent
      expect(line()).toContain('Opening the pages one by one.')
      await act(async () => void vi.advanceTimersByTime(8 * 60_000))
      expect(line()).toContain('The crawl has not answered.')
      mocks.findings = { ...CHECKS, runs: [{ id: 'g9', gate: 'crawl', status: 'pass' }, ...CHECKS.runs] }
      await render()
      expect(line()).toContain('every page matches the map')
    } finally {
      vi.useRealTimers()
    }
  })

  it('have one filled button: the worst story while another is open, then its own check', async () => {
    const filled = () => [...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent?.trim())
    await render('/inventory?story=s1')
    expect(filled()).toEqual(['Open the worst story'])
    await press(button('Open the worst story'))
    expect(address).toBe('/inventory?story=s2')
    expect(filled()).toEqual(['Check this story'])
  })

  it('leave the filled button to the whole check while nothing is broken', async () => {
    mocks.tree = { tree: [TREE.tree[0]!] }
    mocks.inventory = { ...MAP, summary: { total: 1, verified: 1, regressed: 0, stub: 0 } }
    await render()
    expect([...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent?.trim())).toEqual(['Check every action'])
    expect(one('inventory-states')).toBeNull()
  })

  it('say when they could not be read, never "no stories"', async () => {
    mocks.errors = { '/user-stories': 'HTTP 500' }
    await render()
    expect(host.textContent).toContain('HTTP 500')
    expect(host.textContent).not.toContain('no user stories')
  })

  it('leave a viewer the reading, without the buttons, and say why', async () => {
    mocks.canEdit = false
    await render()
    for (const name of ['Check every action', 'Crawl the app', 'Check this story', 'Crawl its pages']) expect(button(name), name).toBeUndefined()
    expect(document.body.textContent).toContain('You can look at this app, not change it.')
  })
})

describe('all actions', () => {
  it('stand page by page, the broken page first, with the state the checks found', async () => {
    await render('/inventory?tab=tree')
    expect(rows('inventory-page')[0]).toMatch(/^\/checkout2Pay.*Stopped working/)
    expect(rows('inventory-action-row')).toHaveLength(3)
  })

  it('open the worst action also when the map file is read before the checked states', async () => {
    mocks.treeLoading = true
    await render('/inventory?tab=tree')
    expect(rows('inventory-action-row')).toHaveLength(0)
    mocks.treeLoading = false
    await render('/inventory?tab=tree')
    expect(one('inventory-action-pane')?.querySelector('h3')?.textContent).toBe('Pay')
    expect(one('inventory-action-pane')?.textContent).toContain('Stopped working')
  })

  it('open the action a bug report links to', async () => {
    await render('/inventory?action=n3')
    expect(one('inventory-action-pane')?.textContent).toContain('Apply coupon')
    expect(one('inventory-action-missing')).toBeNull()
  })

  it('say when the linked action is not on the map', async () => {
    await render('/inventory?action=gone')
    expect(one('inventory-action-missing')).not.toBeNull()
  })

  it('take the old Live probes link and show the probes in the action', async () => {
    mocks.probes = { runs: [{ status: 'failed', latency_ms: 90, error_message: 'answered 500', ran_at: '2026-12-24T00:00:00Z' }, { status: 'passed', latency_ms: 80, ran_at: '2026-12-23T00:00:00Z' }] }
    await render('/inventory?tab=synthetic')
    expect(one('inventory-action-pane')?.textContent).toContain('1 of the last 2 passed')
    expect(one('inventory-action-pane')?.textContent).toContain('answered 500')
  })
})

describe('code checks', () => {
  beforeEach(() => {
    mocks.findings = CHECKS
  })

  it('list the map’s own open findings, worst first, and every check’s last run', async () => {
    await render('/inventory?tab=gates')
    const list = rows('inventory-finding-row')
    expect(list).toHaveLength(2)
    expect(list[0]).toContain('The answer has no order number')
    expect(host.textContent).not.toContain('Accepted before')
    expect(one('inventory-gate-status')?.textContent).toContain('Not run yet')
    expect(one('inventory-other-findings')?.textContent).toContain('1 more finding')
    // The finding leads to the action it is about.
    expect(one('inventory-finding')?.querySelector('a[href="/inventory?tab=tree&action=n2"]')?.textContent).toBe('Pay')
  })

  it('open what the crawl found for the old Out of sync link; its page is not a file', async () => {
    await render('/inventory?tab=drift')
    expect(one('inventory-finding')?.textContent).toContain('On the page, not in the map')
    expect(button('Open file')).toBeUndefined()
  })

  it('leave the open thing behind when the tab changes', async () => {
    await render('/inventory?tab=gates&finding=f1&project=p1')
    await press([...host.querySelectorAll('[role="tab"]')].find((t) => t.textContent === 'All actions'))
    expect(address).toBe('/inventory?project=p1&tab=tree')
  })
})

describe('inventorySentence', () => {
  it('says what is broken first, then what is proven', () => {
    expect(inventorySentence({ total: 10, verified: 4, regressed: 1, stub: 2 })).toBe(
      '3 of 10 actions are broken.',
    )
    expect(inventorySentence({ total: 5, verified: 5, regressed: 0, stub: 0 })).toBe('All 5 actions work and a test proves each one.')
    expect(inventorySentence({ total: 5, verified: 1, regressed: 0, stub: 0 })).toBe(
      'Nothing is broken. 1 of 5 actions has a test that proves it works.',
    )
    // Not one proven: "Nothing is broken" stood above "No actions yet" (2026-12-29).
    expect(inventorySentence({ total: 25, verified: 0, regressed: 0, stub: 0 })).toBe('Nothing is proven yet: no test shows that any of the 25 actions works.')
  })
})
