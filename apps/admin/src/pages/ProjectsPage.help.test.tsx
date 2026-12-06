/**
 * @vitest-environment jsdom
 */

/**
 * Manage apps with 10 apps that have all received a report and none in the last 24 hours
 * (MUSHI-152aa238): the strip and the page help a user sees say "with reports", never
 * "ingesting" or "which apps are receiving reports", and the help still describes the keys
 * the strip shows. Only the data layer is mocked; the page copy (lib/copy.ts) is real.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const STATS = {
  projectCount: 10,
  projectsWithReports: 10,
  neverIngestedCount: 0,
  reportsLast24h: 0,
  reportsLast30d: 40,
  sdkConnectedCount: 10,
  activeKeyCount: 10,
  staleKeyCount: 0,
  topPriority: 'healthy',
}

const PROJECTS = Array.from({ length: 10 }, (_, i) => ({
  id: `p${i}`,
  name: `app-${i}`,
  slug: `app-${i}`,
  created_at: '2026-01-01T00:00:00Z',
  organization_id: null,
  organization_role: 'owner',
  api_keys: [{ id: `k${i}`, key_prefix: 'mushi_abc', created_at: '2026-01-01T00:00:00Z', is_active: true, revoked: false, last_seen_at: '2026-11-01T00:00:00Z' }],
  active_key_count: 1,
  member_count: 1,
  members: [],
  report_count: 4,
  last_report_at: '2026-11-01T00:00:00Z',
  pdca_bottleneck: null,
  pdca_bottleneck_label: null,
  primary_repo: null,
  sdk_version: '1.37.0',
  sdk_latest_version: '1.37.0',
  sdk_status: 'up-to-date',
}))

let statsLoaded = true

function dataFor(path: string): unknown {
  if (path === '/v1/admin/projects/stats') return statsLoaded ? STATS : null
  if (path.startsWith('/v1/admin/projects')) return { projects: PROJECTS, admin_host: null }
  if (path === '/v1/org') return { organizations: [] }
  return null
}

const pageData = (data: unknown) => ({ data, loading: false, error: null, errorMessage: null, isValidating: false, lastFetchedAt: null, reload: vi.fn() })

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => pageData(path ? dataFor(path) : null),
}))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string) => ({ ok: true, data: dataFor(path) })),
  apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })),
  invalidateApiCache: () => {},
  supabase: {
    auth: { getSession: async () => ({ data: { session: null } }) },
    channel: () => ({ on() { return this }, subscribe() { return this } }),
    removeChannel: () => {},
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p0', setActiveProjectIdSnapshot: () => {} }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))
vi.mock('../components/ProjectFavicon', () => ({ ProjectFavicon: () => null }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { ProjectsPage } from './ProjectsPage'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  statsLoaded = true
  window.localStorage.clear()
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Manage apps with every app reported to and nothing in 24 hours', () => {
  it('shows "With reports 10" and help that counts reports and keys without saying the apps ingest', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/projects'] }, createElement(ProjectsPage)))
    })

    const figure = host.querySelector('[data-testid="projects-snapshot-With reports"]')
    expect(figure).not.toBeNull()
    expect(figure!.querySelector('dd')!.textContent).toBe('10')
    expect(host.querySelector('[data-testid="projects-snapshot-Ingesting"]')).toBeNull()

    const trigger = host.querySelector('[data-testid="help-popover-trigger"]') as HTMLButtonElement
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger.click()
    })
    const help = document.body.textContent ?? ''
    expect(help).toContain('how many apps have received a report and how many reports arrived in the last 24 hours')
    expect(help).toContain('how many apps have an SDK key that checked in, how many keys are active, and how many were never seen')
    expect(help).not.toMatch(/which apps ingest|which apps are receiving reports|apps ingesting/i)
  })
})

// 2026-12-04: with /projects/stats slow, the page said "EMPTY" and "No apps in this workspace yet"
// above a list of ten apps, with a row of zeros. Until the stats answer, none of that is drawn.
describe('Manage apps while the counts are still loading', () => {
  it('claims no empty workspace and shows no zero figures over the loaded list', async () => {
    statsLoaded = false
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/projects?tab=list'] }, createElement(ProjectsPage)))
    })
    const text = host.textContent ?? ''
    expect(text).toContain('app-0')
    expect(text).not.toContain('No apps in this workspace yet')
    expect(text).not.toContain('EMPTY')
    expect(host.querySelector('[data-testid^="projects-snapshot-"]')).toBeNull()
  })
})

// 2026-12-04: the app panel's toolbar was seven controls and a select, four rows at 390.
describe('Manage apps app panel toolbar', () => {
  it('has one main action, Settings and a More menu; making a key sits with the keys', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/projects?tab=list'] }, createElement(ProjectsPage)))
    })
    const bar = host.querySelector('[data-testid="project-toolbar-p0"]') as HTMLElement
    expect(bar).not.toBeNull()
    expect(bar.children).toHaveLength(3)
    const text = bar.textContent ?? ''
    expect(text).toContain('Open bugs')
    expect(text).toContain('Settings')
    // The More menu is a borderless ⋯ named for screen readers (owner 2026-12-06, button hierarchy).
    expect(text).toContain('⋯')
    expect(bar.querySelector('[aria-label$="more actions"]')).not.toBeNull()
    for (const moved of ['Make key', 'Delete', 'Rename', 'Test report', 'Integrations']) expect(text).not.toContain(moved)
    expect(bar.querySelector('select')).toBeNull()
    expect(host.querySelector('[data-testid="mint-key-p0"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="generate-key-p0"]')).not.toBeNull()
  })
})
