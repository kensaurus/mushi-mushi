/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/pipeline/pipelineReadability.test.tsx
 * PURPOSE: Stage descriptions, age labels, chart legends, the /users
 *          directory headers and the left nav labels read at 14px on a
 *          1440px desktop, and a stage description is not clipped.
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearLastGood } from '../../lib/lastGoodCache'
import type { PipelineGroup, PipelineItem, PipelineStage } from '../../lib/pipeline'
import { StackedShareBar } from '../charts/StackedShareBar'
import { FunnelLegend, PipelineFunnel } from './PipelineFunnel'
import { PipelineGroups } from './PipelineGroups'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: api.apiFetch }))
vi.mock('../../lib/useEntitlements', () => ({
  useEntitlements: () => ({ isSuperAdmin: true, loading: false }),
}))
vi.mock('../ui/app-group', () => ({
  AppGroupSection: ({ children }: { children?: unknown }) => children ?? null,
}))

import { UsersPage } from '../../pages/UsersPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ADMIN = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const NOW = Date.parse('2026-12-05T12:00:00Z')

const USER = {
  user_id: 'u1',
  email: 'ada@example.com',
  signed_up_at: '2026-01-01T00:00:00Z',
  last_sign_in_at: null,
  signup_plan: null,
  role: null,
  project_count: 1,
  current_plan: 'hobby',
  reports_last_30d: 2,
  last_report_at: '2026-12-01T00:00:00Z',
}

const item = (id: string): PipelineItem => ({
  id,
  projectId: 'p1',
  reportId: `r-${id}`,
  title: `Report ${id}`,
  repo: 'o/r',
  prNumber: 1,
  prUrl: 'https://github.com/o/r/pull/1',
  queueId: null,
  since: '2026-11-01T12:00:00Z',
  lastError: null,
  lastEventAt: null,
  lastEventLabel: null,
  failingChecks: [],
  review: null,
  queueDetail: null,
  blocked: {},
})

const group: PipelineGroup = {
  id: 'review_changes',
  stage: 'review',
  tone: 'stuck',
  label: 'The review asked for changes',
  count: 2,
  oldestAt: '2026-11-01T12:00:00Z',
  actions: ['re_review'],
  settings: null,
  items: [item('a')],
}

const stages: PipelineStage[] = [
  { id: 'reported', label: 'Reported', count: 3, stuck: 1, oldestAt: '2026-11-01T00:00:00Z', groups: [] },
  { id: 'triaged', label: 'Diagnosed', count: 2, stuck: 0, oldestAt: '2026-11-02T00:00:00Z', groups: [] },
]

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
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  clearLastGood()
  api.apiFetch.mockReset()
  api.apiFetch.mockImplementation((path: string) => {
    if (path.startsWith('/v1/super-admin/users')) {
      return Promise.resolve({ ok: true, data: { users: [USER], next_cursor: null, limit: 100 } })
    }
    if (path.startsWith('/v1/super-admin/metrics')) {
      return Promise.resolve({
        ok: true,
        data: { total_users: 1, paid_users: 0, mrr_usd: 0, signups_last_7d: 0, signups_last_30d: 1, churn_last_30d: 0 },
      })
    }
    return Promise.resolve({ ok: false, error: { message: `unexpected ${path}`, code: 'TEST' } })
  })
  host = document.createElement('div')
  host.style.width = '1440px'
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.getElementById('readability-css')?.remove()
})

function px(el: Element): number {
  return Number.parseFloat(getComputedStyle(el).fontSize)
}

function declaration(css: string, selector: string): string {
  const body = css.match(new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1]
  const size = body?.match(/font-size:\s*([^;]+);/)?.[1]?.trim()
  if (!size) throw new Error(`no font-size on ${selector}`)
  return size
}

async function paintType(): Promise<void> {
  const classNames = new Set<string>(['text-sm', 'text-xs', 'text-2xs', 'text-3xs', 'line-clamp-2'])
  for (const el of [host, ...Array.from(host.querySelectorAll('*'))]) {
    for (const token of (el.getAttribute('class') ?? '').split(/\s+/)) if (token) classNames.add(token)
  }
  const require = createRequire(import.meta.url)
  const fromVite = createRequire(require.resolve('@tailwindcss/vite'))
  const { compile } = await import(fromVite.resolve('@tailwindcss/node')) as {
    compile: (css: string, options: { base: string; onDependency: () => void }) => Promise<{ build: (candidates: string[]) => string }>
  }
  const compiler = await compile('@import "tailwindcss";\n@import "./src/styles/theme-tokens.css";\n', {
    base: ADMIN,
    onDependency() {},
  })
  const theme = readFileSync(join(ADMIN, 'src/styles/theme-tokens.css'), 'utf8')
  const components = readFileSync(join(ADMIN, 'src/styles/components.css'), 'utf8')
  const text3 = theme.match(/--text-3xs:\s*([^;]+);/)?.[1]?.trim()
  const text2 = theme.match(/--text-2xs:\s*([^;]+);/)?.[1]?.trim()
  if (!text3 || !text2) throw new Error('theme tokens missing')
  const style = document.createElement('style')
  style.id = 'readability-css'
  style.textContent = [
    'html { font-size: 16px; }',
    `:root { --text-3xs: ${text3}; --text-2xs: ${text2}; }`,
    compiler.build([...classNames]),
    `.nav-link { font-size: ${declaration(components, '.nav-link')}; }`,
    `.nav-section { font-size: ${declaration(components, '.nav-section')}; }`,
  ].join('\n')
  document.head.appendChild(style)
  document.documentElement.style.fontSize = '16px'
}

describe('desktop reading size at 1440px', () => {
  it('renders stage descriptions, ages, legends, directory headers and nav labels at 14px without clipping', async () => {
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(
            'div',
            null,
            createElement(PipelineFunnel, { stages, openers: null, selected: null, onSelect: () => undefined, now: NOW }),
            createElement(FunnelLegend, { stages }),
            createElement(StackedShareBar, {
              ariaLabel: 'Who opens fixes',
              segments: [
                { key: 'local', label: 'Local', value: 2, barClass: 'bg-info', textClass: 'text-info', glyph: '■' },
                { key: 'nobody', label: 'Nobody', value: 1, barClass: 'bg-danger', textClass: 'text-danger', glyph: '▲' },
              ],
            }),
            createElement(PipelineGroups, {
              groups: [group],
              projectNames: new Map(),
              showApp: false,
              now: NOW,
              busyKey: null,
              results: new Map(),
              onAction: () => undefined,
            }),
            createElement(UsersPage),
            createElement('a', { className: 'nav-link' }, 'Pipeline'),
            createElement('p', { className: 'nav-section' }, 'Work'),
          ),
        ),
      )
    })

    const description = host.querySelector('[data-testid="pipeline-stage-reported-plain"]')
    const age = [...host.querySelectorAll('[data-testid="pipeline-stage-reported"] span')].find((el) => el.textContent?.startsWith('oldest'))
    const legend = host.querySelector('[data-testid="pipeline-funnel-legend"]')
    const chartLegend = host.querySelector('[data-testid="stacked-share-bar"]')?.parentElement?.querySelector('ul')
    const groupAge = host.querySelector('[data-testid="pipeline-group-review_changes-age"]')
    const email = [...host.querySelectorAll('th')].find((el) => el.textContent === 'Email')
    const navLink = host.querySelector('.nav-link')
    const navSection = host.querySelector('.nav-section')
    expect(description).not.toBeNull()
    expect(age).toBeTruthy()
    expect(legend).not.toBeNull()
    expect(chartLegend).not.toBeNull()
    expect(groupAge).not.toBeNull()
    expect(email, 'directory header').toBeTruthy()
    expect(navLink).not.toBeNull()
    expect(navSection).not.toBeNull()

    await paintType()

    for (const el of [description, age, legend, chartLegend, groupAge, email, navLink, navSection]) {
      expect(px(el!), el!.className || el!.tagName).toBeGreaterThanOrEqual(14)
    }
    const clamp = getComputedStyle(description!).webkitLineClamp
    expect(clamp === 'none' || clamp === '' || clamp === 'unset').toBe(true)
    expect(description!.className).not.toMatch(/line-clamp/)
    expect(description!.textContent).toContain('New bug reports')
  })
})
