/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/first-load.rules.test.tsx
 * PURPOSE: The first paint of Security and Screens keeps details closed, keeps
 *          visible code within 20 lines, and keeps setup forms in Settings or
 *          a drawer. A panel opened by initial state, and a one-line expression
 *          that renders 21 lines, fail the same rules.
 */
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecFindingView, SecurityCheckResponse } from '../lib/securityCheckView'

const state = vi.hoisted(() => ({
  security: null as unknown,
  screens: null as unknown,
}))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async () => ({ ok: true, data: null }),
  apiFetchMutate: async () => ({ ok: true, data: {} }),
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const data = !path ? null : path.includes('/ux-scorecard') ? state.screens : path.endsWith('/security-check') ? state.security : path === '/v1/admin/projects' ? { projects: [{ id: 'p1', name: 'Example' }] } : null
    return { data, loading: false, error: null, errorCode: null, isValidating: false, reload: () => {}, lastFetchedAt: null }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))

import { SecurityPage } from './SecurityPage'
import { ScreensPage } from './ScreensPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SQL = Array.from({ length: 25 }, (_, i) => `alter table public.t${i} enable row level security;`).join('\n')

function finding(): SecFindingView {
  return {
    reportId: 'r1',
    title: 'Table open to the internet: notes',
    severity: 'critical',
    state: 'open',
    ruleId: 'rls_off_exposed',
    target: { kind: 'table', name: 'notes' },
    evidence: { kind: 'anon_read', reproduced: true, count: 3, columns: ['body', 'id'], detail: 'A request with only the public key can read 3 rows.' },
    advisors: [],
    migration: SQL,
    proof: null,
    fixPrUrl: null,
    firstSeenAt: '2026-12-02T00:00:00Z',
    updatedAt: null,
  }
}

function securityData(): SecurityCheckResponse {
  return {
    available: true,
    supabaseConnected: true,
    running: false,
    lastRun: { id: 'run1', status: 'done', trigger: 'manual', started_at: '2026-12-02T05:40:00Z', finished_at: '2026-12-02T05:41:00Z', summary: { status: 'done', checked: ['tables'], notChecked: [], findings: [] } },
    findings: [finding()],
    settings: { liveTests: true, publicKeySet: true, testLoginsSet: false, rulesOff: [], severityOverrides: [], accepted: [], updatedAt: null },
  }
}

function screensData() {
  const run = {
    local_run_id: 'run-1',
    status: 'done',
    started_at: '2026-12-02T05:40:00Z',
    platform: 'web',
    start_url: 'https://example.test/',
    env_url: null,
    saved: 2,
    counts: { typical: 7, pages: 2 },
  }
  return {
    run,
    runs: [run],
    rows: [
      { key: '/credits', label: 'Spend credits', overall: 3, issues: [], history: [], sameAs: null, scores: {}, why: {} },
      { key: '/ci', label: 'CI runners', overall: 8, issues: [], history: [], sameAs: null, scores: {}, why: {} },
    ],
    causes: [],
    reports: [],
    viewport: '1440x900',
  }
}

/** Lines in each visible `<pre>`. A closed `<details>` hides its code. */
function visibleCodeLengths(root: ParentNode): number[] {
  return [...root.querySelectorAll('pre')]
    .filter((pre) => !pre.closest('details:not([open])'))
    .map((pre) => (pre.textContent ?? '').split('\n').length)
    .filter((n) => n > 0)
}

function setupForms(root: ParentNode) {
  return [...root.querySelectorAll('input, select, textarea, form')].filter((el) => {
    if (el.closest('[role="dialog"]')) return false
    const label = `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('placeholder') ?? ''}`
    if (/search|filter|sort/i.test(label)) return false
    if (el.getAttribute('type') === 'search') return false
    if (el.getAttribute('type') === 'checkbox' && (el.getAttribute('aria-label') ?? '').startsWith('Select:')) return false
    return true
  })
}

function assertFirstLoad(root: ParentNode) {
  const open = [...root.querySelectorAll('details')].filter((d) => (d as HTMLDetailsElement).open)
  expect(open.map((d) => d.getAttribute('data-testid') ?? d.textContent?.slice(0, 40))).toEqual([])
  expect(visibleCodeLengths(root).filter((n) => n > 20)).toEqual([])
  expect(setupForms(root).map((el) => `${el.tagName} ${el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? ''}`)).toEqual([])
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Element.prototype.scrollIntoView = () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.security = null
  state.screens = null
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Security and Screens on first load', () => {
  it('Security starts closed, hides a 25-line migration, and that migration can still be opened and copied', async () => {
    state.security = securityData()
    act(() => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/security'] }, createElement(SecurityPage)))
    })
    assertFirstLoad(document.body)
    expect(document.body.textContent).toContain('Table open to the internet: notes')
    expect(document.body.textContent).not.toContain('alter table public.t24')

    await act(async () => (document.body.querySelector('[data-testid="security-finding-review"]') as HTMLButtonElement).click())
    const drawer = document.body.querySelector('[role="dialog"]') as HTMLElement
    expect(drawer).toBeTruthy()
    expect(drawer.querySelector('pre')).toBeNull()
    const toggle = drawer.querySelector('[data-testid="code-block-toggle"]') as HTMLButtonElement
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('25 lines')

    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    act(() => toggle.click())
    const pre = drawer.querySelector('pre')
    expect(pre).toBeTruthy()
    expect(pre!.textContent!.split('\n')).toHaveLength(20)
    expect(pre!.textContent).not.toContain('t24')
    const copy = drawer.querySelector('button[aria-label^="Copy"]') as HTMLButtonElement
    await act(async () => copy.click())
    expect(writeText).toHaveBeenCalledWith(SQL)
    act(() => (drawer.querySelector('[data-testid="code-block-all"]') as HTMLButtonElement).click())
    expect(drawer.querySelector('pre')!.textContent!.split('\n')).toHaveLength(25)
  })

  it('Screens starts closed: groups shut, no long code, no setup form on the status view', () => {
    state.screens = screensData()
    act(() => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/screens'] }, createElement(ScreensPage)))
    })
    assertFirstLoad(document.body)
    const needs = document.body.querySelector('[data-testid="screens-group-section-needsWork"]') as HTMLDetailsElement
    expect(needs).toBeTruthy()
    expect(needs.open).toBe(false)
    expect(document.body.textContent).toContain('Spend credits')
  })
})

function OpenByState() {
  const [expanded] = useState(true)
  return <details open={expanded}><summary>Guide</summary><p>Shown on first load.</p></details>
}

function LongSnippet() {
  const code = Array.from({ length: 21 }, (_, i) => `line ${i}`).join('\n')
  return <pre>{code}</pre>
}

function ClosedView() {
  const [open] = useState(false)
  const code = Array.from({ length: 21 }, (_, i) => `line ${i}`).join('\n')
  return <details open={open}><summary>View</summary><pre>{code}</pre></details>
}

describe('rendered failures', () => {
  it('a panel opened by initial state fails', () => {
    act(() => root.render(createElement(OpenByState)))
    const details = host.querySelector('details') as HTMLDetailsElement
    expect(details.open).toBe(true)
  })

  it('a one-line expression that renders 21 lines fails, and the same lines behind a closed view do not', () => {
    act(() => root.render(createElement(LongSnippet)))
    expect(visibleCodeLengths(host).filter((n) => n > 20)).toEqual([21])
    act(() => root.render(createElement(ClosedView)))
    expect(visibleCodeLengths(host).filter((n) => n > 20)).toEqual([])
    expect((host.querySelector('details') as HTMLDetailsElement).open).toBe(false)
  })
})
