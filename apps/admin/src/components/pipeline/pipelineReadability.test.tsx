/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/pipeline/pipelineReadability.test.tsx
 * PURPOSE: At the console's type roles (ADR 0078) on a 1440px desktop: left
 *          nav labels 14px; stage names, legends and the /users and
 *          sidebar headers 13px; ages at the 12px floor. A stage name
 *          is not clipped.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearLastGood } from '../../lib/lastGoodCache'
import type { PipelineGroup, PipelineItem, PipelineStage } from '../../lib/pipeline'
import { StackedShareBar } from '../charts/StackedShareBar'
import { PipelineFunnel } from './PipelineFunnel'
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
})

// jsdom applies no Tailwind utilities (they sit in @layer) and resolves no var(), so a computed
// font-size proves nothing here. Read the size the way the browser would pick it: the nearest
// text-* class (or the components.css rule for nav classes), resolved through the real tokens.
const THEME = readFileSync(join(ADMIN, 'src/styles/theme-tokens.css'), 'utf8')
const COMPONENTS = readFileSync(join(ADMIN, 'src/styles/components.css'), 'utf8')
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const token = (name: string): string | null =>
  THEME.match(new RegExp(String.raw`${escapeRe(name)}:\s*([^;]+);`))?.[1]?.trim() ?? null
// text-sm is Tailwind's own step (0.875rem); the theme overrides the smaller ones.
const SIZES: Record<string, string> = {
  'text-sm': token('--text-sm') ?? '0.875rem',
  'text-xs': token('--text-xs')!,
  'text-2xs': token('--text-2xs')!,
  'text-3xs': token('--text-3xs')!,
}
const rem = (v: string): number => {
  const ref = v.match(/^var\((--text-[\w-]+)\)$/)?.[1]
  const value = ref ? SIZES[ref.slice(2)] ?? '' : v
  const n = Number.parseFloat(value)
  if (!value.endsWith('rem') || !Number.isFinite(n)) throw new Error(`unreadable size ${v}`)
  return n * 16
}

function declaration(css: string, selector: string): string {
  const body = css.match(new RegExp(String.raw`(?:^|\n)${escapeRe(selector)} \{([^}]*)\}`))?.[1]
  const size = body?.match(/font-size:\s*([^;]+);/)?.[1]?.trim()
  if (!size) throw new Error(`no font-size on ${selector}`)
  return size
}

function px(el: Element): number {
  for (let at: Element | null = el; at && at !== host; at = at.parentElement) {
    const classes = (at.getAttribute('class') ?? '').split(/\s+/)
    for (const nav of ['nav-link', 'nav-section']) if (classes.includes(nav)) return rem(declaration(COMPONENTS, `.${nav}`))
    const size = classes.find((c) => c in SIZES)
    if (size) return rem(SIZES[size]!)
  }
  return 16
}

describe('desktop reading size at 1440px', () => {
  it('reads at the console type roles (ADR 0078): nav 14 px, captions and headers 13 px, ages at the 12 px floor, nothing clipped', async () => {
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(
            'div',
            null,
            createElement(PipelineFunnel, { stages, selected: null, onSelect: () => undefined, now: NOW }),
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

    const stageName = [...host.querySelectorAll('[data-testid="pipeline-stage-reported"] span')].find((el) => el.childElementCount === 0 && el.textContent === 'Reported')
    const age = [...host.querySelectorAll('[data-testid="pipeline-stage-reported"] span')].find((el) => el.textContent?.startsWith('oldest'))
    const chartLegend = host.querySelector('[data-testid="stacked-share-bar"]')?.parentElement?.querySelector('ul')
    const groupAge = host.querySelector('[data-testid="pipeline-group-review_changes-age"]')
    const email = [...host.querySelectorAll('th')].find((el) => el.textContent === 'Email')
    const navLink = host.querySelector('.nav-link')
    const navSection = host.querySelector('.nav-section')
    expect(stageName).toBeTruthy()
    expect(age).toBeTruthy()
    expect(chartLegend).not.toBeNull()
    expect(groupAge).not.toBeNull()
    expect(email, 'directory header').toBeTruthy()
    expect(navLink).not.toBeNull()
    expect(navSection).not.toBeNull()

    // Body: the sidebar's page names.
    expect(px(navLink!), 'nav link').toBeGreaterThanOrEqual(14)
    // Secondary: a stage's name, legends, table and sidebar headers.
    for (const el of [stageName, chartLegend, email, navSection]) {
      expect(px(el!), el!.className || el!.tagName).toBeGreaterThanOrEqual(13)
    }
    // Metadata: ages, at the owner's 12 px floor (ADR 0078), never below it.
    for (const el of [age, groupAge]) {
      expect(px(el!), el!.className || el!.tagName).toBeGreaterThanOrEqual(12)
    }
    expect(stageName!.className).not.toMatch(/line-clamp|truncate/)
    // What the stage means is its hint here, and a sentence over its groups once pressed (PipelinePage).
    expect(host.querySelector('[data-testid="pipeline-stage-reported"]')!.getAttribute('title')).toBe('New bug reports')
  })
})
