/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/JourneysPage.test.tsx
 * PURPOSE: What the Journey optimizer shows for an app without anything, with a scan only, with too few
 *          page changes and with enough; and that a scan started here is read again until it is done.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ data: null as unknown, error: null as string | null, steps: [] as object[], paths: [] as string[], reloads: 0, reload: () => {} }))
h.reload = () => { h.reloads++ }

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const journeys = path?.includes('/journeys?')
    if (journeys && h.paths.at(-1) !== path) h.paths.push(path!)
    return { data: journeys ? h.data : null, loading: false, isValidating: false, error: journeys ? h.error : null, errorCode: null, lastFetchedAt: null, reload: h.reload }
  },
}))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ data: { projects: [{ project_id: 'p1', steps: h.steps }] }, resolved: true, hasAnyProject: true, error: null, activeProject: null, reload: () => {} }) }))
vi.mock('../lib/useEntitlements', () => ({ isByokLocked: () => false, useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null, has: () => true }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../components/journeys/JourneyCanvas', () => ({ JourneyCanvas: ({ mode }: { mode: string }) => createElement('i', { 'data-canvas': mode }) }))

import type { JourneyFinding, JourneyMap, JourneyNode, JourneyScan, JourneysData } from '../lib/journeys'
import { JourneysPage } from './JourneysPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = '2026-12-20T09:00:00Z'
const node = (path: string, visits: number): JourneyNode => ({ path, label: path, visits, entries: visits, exits: 0, exitRate: null, inScan: true, inbound: 1, outbound: 1, depth: 0, broken: false, issues: [] })
const STATS: JourneyMap['stats'] = { sessions: 0, pageViews: 0, pages: 2, avgPagesPerSession: null, bounceRate: null, sampled: false }
const SCAN: JourneyScan = { id: 's1', status: 'done', baseUrl: 'https://shop.test', pageCount: 14, error: null, createdAt: '2026-12-19T09:00:00Z', finishedAt: '2026-12-19T09:05:00Z' }
const answer = (map: Partial<JourneyMap> = {}, over: Partial<JourneysData> = {}): JourneysData => ({
  days: 30, liveUrl: 'https://shop.test', scan: null, mapScan: null, visits: 0, recording: { until: null, sampleRate: 0.1 },
  map: { nodes: [node('/', 0), node('/cart', 0)], edges: [], flows: [], findings: [], score: 100, rootPath: '/', stats: STATS, ...map }, ...over,
})
const visited = (moves: number, over: Partial<JourneysData> = {}, stats: Partial<JourneyMap['stats']> = {}) =>
  answer({ nodes: [node('/', 40), node('/cart', moves)], edges: [{ from: '/', to: '/cart', moves, linked: true }, { from: '/', to: '/', moves: 500, linked: true }], stats: { ...STATS, sessions: 40, pageViews: 90, avgPagesPerSession: 2.3, bounceRate: 0.25, ...stats } }, { visits: 40, ...over })

let host: HTMLDivElement
let root: Root
const mount = () => act(async () => root.render(createElement(MemoryRouter, null, createElement(JourneysPage))))
const byTest = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const figures = () => Object.fromEntries([...byTest('journeys-figures')!.children].map((d) => [d.querySelector('dt')!.textContent!.trim(), d.querySelector('dd')!.textContent]))
const canvas = () => host.querySelector('[data-canvas]')?.getAttribute('data-canvas') ?? null
const text = () => host.textContent!

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'], now: new Date(NOW) })
  window.matchMedia = ((media: string) => ({ matches: false, media, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  Object.assign(h, { data: answer(), error: null, steps: [], paths: [], reloads: 0 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('Journeys, by what there is to show', () => {
  it('nothing yet: says what the map needs, with the SDK link only while it is missing', async () => {
    h.data = answer({ nodes: [], stats: { ...STATS, pages: 0 } })
    await mount()
    expect(byTest('journeys-getting-started')!.querySelector('a[href="/connect"]')).not.toBeNull()
    expect(byTest('journeys-figures')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    h.steps = [{ id: 'sdk_installed', complete: true }]
    await mount()
    expect(byTest('journeys-getting-started')!.querySelector('a[href="/connect"]')).toBeNull()
    // Tracking can be off on purpose: say how to tell Mushi Mushi.
    expect(byTest('journeys-getting-started')!.textContent).toContain('does not track visits on purpose')
  })

  it('a scan without visits draws the site, and says that these are links and not people', async () => {
    h.data = answer({ score: 82, findings: [] }, { scan: SCAN, mapScan: SCAN })
    await mount()
    expect(canvas()).toBe('sitemap')
    expect(text()).toContain('Map from the site scan only')
    expect(figures()['Journey score']).toBe('82')
  })

  it('too few page changes: no map of ways, where visits start instead, and how many are missing', async () => {
    h.data = visited(29)
    await mount()
    expect(canvas()).toBeNull()
    expect(text()).toContain('29 page changes recorded so far. The map of ways between pages draws from 30.')
    expect(figures()).toMatchObject({ 'Pages per visit': '2.3', 'Leave after one page': '25%', 'Journey score': '—' })
  })

  it('enough page changes draw the ways people take', async () => {
    h.data = visited(30)
    await mount()
    expect(canvas()).toBe('flow')
    expect(text()).not.toContain('recorded so far')
  })

  it('page changes that were not recorded are never shown as short visits', async () => {
    h.data = visited(30, { pageChanges: { longVisits: 20, longOnePage: 19, missing: true, newerVisits: 2 } }, { pageChangesMissing: true })
    await mount()
    expect(byTest('journeys-pages-note')!.textContent).toContain('not measured yet')
    expect(Object.keys(figures())).not.toContain('Pages per visit')
    expect(Object.keys(figures())).not.toContain('Leave after one page')
    expect(canvas()).toBeNull()
  })

  it('visits that name no screen say how to name them', async () => {
    h.data = answer({ nodes: [], stats: { ...STATS, pages: 0 } }, { visits: 12 })
    await mount()
    expect(byTest('journeys-screens-unnamed')!.textContent).toContain('setScreen()')
    expect(byTest('journeys-getting-started')).toBeNull()
  })
})

describe('Journeys, the problem to start with', () => {
  const problem = (id: string, severity: JourneyFinding['severity'], page: string): JourneyFinding => ({ id, kind: 'dead_end', severity, pages: [page], title: `Problem ${id}`, detail: 'What was seen.', suggestion: 'What to change.', prompt: `Prompt ${id}` })
  const filled = () => [...host.querySelectorAll<HTMLElement>('[data-button-strength="main"]')].map((b) => b.textContent)
  const listed = () => [...host.querySelectorAll('[data-testid="journey-findings"] > li')].map((li) => li.querySelector('p')!.textContent)

  it('leads with the worst one and the one filled button, and lists the others without it', async () => {
    const copied: string[] = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { copied.push(t) } } })
    h.data = visited(30)
    ;(h.data as JourneysData).map.findings = [problem('a', 'medium', '/'), problem('b', 'high', '/cart'), problem('c', 'high', '/')]
    await mount()
    expect(byTest('journey-worst')!.textContent).toContain('Problem b')
    expect(filled()).toEqual(['Copy the prompt to fix it'])
    expect(listed()).toEqual(['Problem a', 'Problem c'])
    await act(async () => byTest('journey-worst-copy')!.click())
    await act(async () => byTest('journey-copy-all')!.click())
    expect(copied[0]).toBe('Prompt b')
    for (const id of ['a', 'b', 'c']) expect(copied[1]).toContain(`Problem ${id}`)
    // Its page picked on the map lists it with the page's other problems.
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show it on the map')!.click())
    expect(listed()).toEqual(['Problem b'])
  })

  it('with one problem there is no list of others; without any, scanning is the step', async () => {
    h.data = visited(30)
    ;(h.data as JourneysData).map.findings = [problem('a', 'low', '/')]
    await mount()
    expect(byTest('journey-findings')).toBeNull()
    expect(text()).not.toContain('What else to improve')
    act(() => root.unmount())
    root = createRoot(host)
    h.data = visited(30)
    await mount()
    expect(byTest('journey-worst')).toBeNull()
    expect(filled()).toEqual(['Scan my site'])
  })
})

describe('Journeys, reading', () => {
  it('another period asks the server for it', async () => {
    h.data = visited(30)
    await mount()
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === '7 days')!.click())
    expect(h.paths.map((p) => p.split('days=')[1])).toEqual(['30', '7'])
  })

  it('a running scan is read again until it lands, then no more', async () => {
    h.data = answer({}, { scan: { ...SCAN, status: 'running', finishedAt: null } })
    await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    const seen = h.reloads
    expect(seen).toBeGreaterThan(0)
    h.data = answer({}, { scan: SCAN, mapScan: SCAN })
    await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(h.reloads).toBe(seen)
  })

  it('a failed read says so, and keeps what is on show', async () => {
    Object.assign(h, { data: null, error: 'Server error' })
    await mount()
    expect(text()).toContain("Couldn't load journeys")
    Object.assign(h, { data: visited(30) })
    await mount()
    expect(text()).not.toContain("Couldn't load journeys")
    expect(canvas()).toBe('flow')
  })
})
