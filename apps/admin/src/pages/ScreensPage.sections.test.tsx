/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/ScreensPage.sections.test.tsx
 * PURPOSE: Screens around its Overview: the past checks and which two can be compared, the first visit for
 *          someone who may change the app and for a viewer, and an older phone check's pictures being read once.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ data: null as unknown, canEdit: true, posts: [] as string[], answers: [] as object[], reloads: 0, reload: () => {} }))
h.reload = () => { h.reloads++ }

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async () => ({ ok: true, data: null }),
  apiFetchMutate: async (path: string) => {
    h.posts.push(path)
    return h.answers.shift() ?? { ok: true, data: null }
  },
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.includes('/ux-scorecard') ? h.data : path === '/v1/admin/projects' ? { projects: [{ id: 'p1', name: 'harbour-shop' }] } : null,
    loading: false, error: null, isValidating: false, reload: h.reload, lastFetchedAt: null,
  }),
}))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, true] }))
vi.mock('../lib/useEntitlements', () => ({ isByokLocked: () => false, useEntitlements: () => ({ projectRole: h.canEdit ? 'owner' : 'viewer', canEditProject: h.canEdit, loading: false, error: null, has: () => true }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: el } = await import('react')
  return { PageHeaderBar: ({ strip, children }: { strip?: unknown; children?: unknown }) => el('header', null, strip as never, children as never) }
})

import { ScreensPage } from './ScreensPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = '2026-12-20T09:00:00Z'
const screen = (key: string, label: string, overall: number) => ({ key, label, overall, issues: [], history: [], sameAs: null, scores: {}, why: {} })
const run = (id: string, day: number, over: object = {}) => ({ local_run_id: id, status: 'done', started_at: `2026-12-${day}T08:00:00Z`, platform: 'web', start_url: 'https://shop.example.test/', env_url: null, saved: 3, counts: { pages: 3 }, ...over })
const RUNS = [
  run('r4', 19, { counts: { pages: 3, bands: { needsWork: 1, ok: 0, good: 2 } } }),
  run('r3', 15),
  run('r2', 12, { status: 'failed', saved: 0, counts: { pages: 0 } }),
  run('r1', 10, { saved: 1, partial: true }),
]
const check = (over: object = {}) => ({ run: RUNS[0], runs: RUNS, rows: [screen('/pay', 'Pay', 3), screen('/home', 'Home', 8)], causes: [], reports: [], viewport: '1440x900', fixesSince: { count: 0, latestAt: null }, moved: null, ...over })

let host: HTMLDivElement
let root: Root
let where = ''
const Where = () => { where = useLocation().search; return null }
const mount = (at = '/screens') => act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(ScreensPage), createElement(Where))))
const byTest = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() })
const button = (words: string, within: Element = host) => [...within.querySelectorAll('button')].find((b) => b.textContent!.trim() === words)
const rows = () => [...byTest('screens-checks')!.querySelectorAll(':scope > li')]
const boxes = () => rows().map((r) => r.querySelector<HTMLInputElement>('input[type="checkbox"]')!)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  Element.prototype.scrollIntoView = () => {}
  Object.assign(h, { data: check(), canEdit: true, posts: [], answers: [], reloads: 0 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('Past checks', () => {
  it('tells each check apart, and marks the one on show', async () => {
    await mount('/screens?view=checks')
    expect(rows()).toHaveLength(4)
    expect(rows()[0]!.textContent).toContain('Showing')
    expect(rows()[0]!.querySelector('[data-testid="screens-check-bands"]')!.getAttribute('aria-label')).toMatch(/^\d+ need work · \d+ OK with problems · \d+ good$/)
    expect(rows()[3]!.textContent).toContain('partial (1 screen)')
    expect(rows().map((r) => !!button('Open', r))).toEqual([false, true, true, true])
  })

  it('compares two finished checks: a third tick lets the oldest go, a check without screens cannot be ticked', async () => {
    await mount('/screens?view=checks')
    expect(boxes().map((b) => b.disabled)).toEqual([false, false, true, false])
    const compare = byTest('screens-compare-two') as HTMLButtonElement
    await click(boxes()[0])
    expect(compare.disabled).toBe(true)
    await click(boxes()[1])
    expect(compare.disabled).toBe(false)
    await click(boxes()[3])
    expect(boxes().map((b) => b.checked)).toEqual([false, true, false, true])
  })

  it('Open goes to that check on the Overview, with nothing of the last one', async () => {
    await mount('/screens?view=checks&screen=%2Fpay&finding=x')
    await click(button('Open', rows()[1]!))
    expect(Object.fromEntries(new URLSearchParams(where))).toEqual({ check: 'r3' })
  })
})

describe('First visit', () => {
  const NONE = { ...check(), run: null, runs: [], rows: [] }

  // It opened by itself, over a page nobody had read yet (walk of 2026-12-27).
  it('says what the page is for, and opens the ways to add screens when asked', async () => {
    h.data = NONE
    await mount()
    expect(host.textContent).toContain("See your app's screens, and what to fix")
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await click(button('Set up checks'))
    expect(where).toBe('?view=add')
    expect(button('Set up checks')).toBeUndefined()
    // The drawer fades out; the button that opens it again is there at once.
    await click(document.querySelector('[role="dialog"] button[aria-label^="Close"]'))
    expect(button('Set up checks')).toBeDefined()
  })

  it('a viewer is told there is nothing yet, and is offered nothing the server refuses', async () => {
    Object.assign(h, { data: NONE, canEdit: false })
    await mount('/screens?view=add')
    expect(host.textContent).toContain('No screens checked yet')
    expect(button('Set up checks')).toBeUndefined()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe('An older phone check whose pictures were never compared', () => {
  const PICTURES = '/v1/admin/projects/p1/ux-scorecard/r4/pictures'

  it('is read batch by batch until none is left, then once more from the server', async () => {
    h.data = check({ picturesLeft: 30 })
    h.answers = [{ ok: true, data: { hashed: 20, remaining: 10 } }, { ok: false, error: { code: 'TIMEOUT' } }, { ok: true, data: { hashed: 10, remaining: 0 } }]
    await mount()
    expect(h.posts).toEqual([PICTURES, PICTURES, PICTURES])
    expect(h.reloads).toBe(1)
  })

  it('stops after a second failure, and asks for nothing for a viewer', async () => {
    h.data = check({ picturesLeft: 30 })
    h.answers = [{ ok: false, error: { code: 'TIMEOUT' } }, { ok: false, error: { code: 'TIMEOUT' } }]
    await mount()
    expect(h.posts).toHaveLength(2)
    expect(h.reloads).toBe(0)
    act(() => root.unmount())
    root = createRoot(host)
    Object.assign(h, { posts: [], canEdit: false })
    await mount()
    expect(h.posts).toEqual([])
  })
})
