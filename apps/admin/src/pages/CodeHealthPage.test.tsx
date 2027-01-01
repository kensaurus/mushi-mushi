/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/CodeHealthPage.test.tsx
 * PURPOSE: What Code size says with sizes from a CI push, with none, with only old ones, and with open
 *          security holes in the dependencies.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const NOW = '2026-12-20T09:00:00Z'
const points = (dimension: string | null, ...values: number[]) => values.map((value, i) => ({ ts: `2026-12-${String(20 - values.length + i).padStart(2, '0')}T08:00:00Z`, value, dimension }))
const file = (id: string, severity: string, line: number, over: object = {}) => ({ id, rule_id: 'god-file', severity, file_path: `src/${id}.tsx`, line, message: `${line} lines`, suggested_fix: null, ...over })
const NONE = { trends: { mobile: {}, web: [], godFileCounts: {}, maxFileLoc: {} }, godFiles: [], latestRunAt: null, latestRunStatus: null, summary: { error_count: 0, warn_count: 0, max_loc: null, latest_bundle_kb: null } }
const FULL = {
  trends: { web: points(null, 310, 330.5), mobile: { ios: points('ios', 420, 410) }, godFileCounts: {}, maxFileLoc: { app: points('app', 2100, 2450) }, unknownKnowns: { 'made-up-kind': points(null, 4, 7) } },
  godFiles: [file('Small', 'warn', 1800), file('Large', 'error', 2450, { suggested_fix: { hint: 'Move the form out.' } }), file('Medium', 'error', 2100)],
  latestRunAt: '2026-12-19T08:00:00Z', latestRunStatus: 'fail', summary: { error_count: 2, warn_count: 1, max_loc: 2450, latest_bundle_kb: 330.5 },
}

const h = vi.hoisted(() => ({ projectId: 'p1' as string | null, size: null as object | null, holes: null as object | null, error: null as string | null }))
vi.mock('../lib/usePageData', async () => {
  const { EMPTY_CODE_HEALTH_STATS } = await import('../components/code-health/CodeHealthStatsTypes')
  return {
    usePageData: (path: string | null) => {
      const size = path?.startsWith('/v1/admin/code-health?')
      return {
        data: !path ? null : size ? h.size : path.endsWith('/vulnerabilities') ? h.holes : path.endsWith('/stats') ? { ...EMPTY_CODE_HEALTH_STATS, projectId: 'p1', projectName: 'Bakery' } : null,
        loading: false, isValidating: false, error: size ? h.error : null, errorCode: null, lastFetchedAt: null, reload: () => {},
      }
    },
  }
})
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ data: { projects: [] }, resolved: true, hasAnyProject: true, error: null, activeProject: null, reload: () => {} }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => h.projectId }))

import { CodeHealthPage } from './CodeHealthPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLElement
let root: Root
async function open(at = '/code-health') {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(CodeHealthPage))))
}
const part = (id: string) => host.querySelector(`[data-testid="${id}"]`)
const text = () => host.textContent!.replace(/\s+/g, ' ')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  window.matchMedia = ((media: string) => ({ matches: false, media, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  Element.prototype.scrollIntoView = () => {}
  Object.assign(h, { projectId: 'p1', size: FULL, holes: null, error: null })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('App weight with sizes from CI', () => {
  it('leads with the files over budget, and its button opens the largest with how to split it', async () => {
    await open()
    expect(part('code-size-status')!.textContent).toContain('The largest has 2,450 lines. The web bundle is 330.5 KB gzipped.')
    const filled = () => [...host.querySelectorAll('[data-button-strength="main"]')].filter((b) => !b.closest('details:not([open])')).map((b) => b.textContent)
    expect(host.querySelectorAll('#god-files details[open]')).toHaveLength(0)
    expect(filled()).toEqual(['Open the largest'])
    await act(async () => part('code-size-status')!.querySelector('button')!.click())
    const row = host.querySelector('#god-files details[open]')!
    expect(row.textContent).toContain('Large.tsx')
    expect(row.textContent).toContain('Move the form out.')
    expect(filled()).toEqual(['Copy split prompt'])
    await act(async () => row.querySelector('summary')!.click())
    expect(filled()).toEqual(['Open the largest'])
  })

  it('compares each bundle and the largest file with the last push and with its budget', async () => {
    await open()
    expect(text()).toMatch(/Web bundle330\.5 KB↑\+20\.5 KB since the last push10% over the target of 300 KB/)
    expect(text()).toMatch(/iOS bundle410\.0 KB↓-10\.0 KB since the last pushwithin the target of 500 KB/)
    expect(text()).toMatch(/Largest file in app2,450 lines↑\+350 since the last pushover the budget of 2,000/)
  })

  // Console walk 2027-01-01: "19718.0 KB", "3844% over the target of 500 KB", for iOS and Android added up.
  it('shows a large size in MB, and holds the two phone apps together to no target', async () => {
    h.size = { ...FULL, trends: { ...FULL.trends, web: [], mobile: { combined: points('combined', 19500, 19718) } }, summary: { ...FULL.summary, latest_bundle_kb: 19718 } }
    await open()
    expect(part('code-size-status')!.textContent).toContain('The mobile bundle (iOS and Android together) is 19.3 MB gzipped.')
    expect(text()).toMatch(/iOS and Android together\)19\.3 MB↑\+218\.0 KB since the last push/)
    expect(text()).not.toContain('the target of')
  })

  it('a mobile size sent with no platform is one app: it keeps its target', async () => {
    h.size = { ...FULL, trends: { ...FULL.trends, web: [], mobile: { combined: points(null, 420, 410) } } }
    await open()
    expect(text()).toMatch(/Mobile bundle410\.0 KB.*within the target of 500 KB/)
    expect(text()).not.toContain('together')
  })

  it('lists the files worst first, each with how to split it', async () => {
    await open()
    const rows = [...host.querySelectorAll('#god-files li')].map((li) => li.textContent!)
    expect(rows.map((r) => /^(\w+)\.tsxsrc\//.exec(r)![1])).toEqual(['Large', 'Medium', 'Small'])
    expect(rows[0]).toContain('Move the form out.')
  })

  it('counts what the code lives with, and the change since the week before', async () => {
    await open()
    expect(part('code-lives-with')!.textContent!.replace(/\s+/g, ' ')).toMatch(/made-up-kind.*7.*\+3/)
  })
})

describe('App weight without current sizes', () => {
  it('says how to send them when CI never did', async () => {
    h.size = NONE
    await open()
    expect(part('code-size-first-step')!.querySelector('a')!.getAttribute('href')).toBe('/projects?tab=list&project=p1')
    expect(part('code-size-status')).toBeNull()
  })

  it('names the day of the last sizes when they are too old to show', async () => {
    h.size = { ...NONE, latestSizeAt: '2026-06-01T08:00:00Z' }
    await open()
    expect(part('code-size-status')!.textContent).toContain('too long ago to show here')
    expect(part('code-size-first-step')).toBeNull()
    expect(host.querySelector('#god-files')).toBeNull()
  })

  it('weekly counts alone never say that the files are within budget', async () => {
    h.size = { ...NONE, trends: { ...NONE.trends, unknownKnowns: { 'made-up-kind': points(null, 4) } } }
    await open()
    expect(part('code-lives-with')!.textContent).toContain('first count')
    expect(part('code-size-status')).toBeNull()
    expect(text()).not.toMatch(/over its budget|under the 2,000-line budget/)
  })

  it('a failed read says so, and not that there are no sizes', async () => {
    Object.assign(h, { size: null, error: 'Server error' })
    await open()
    expect(text()).toContain('code-size data')
    expect(part('code-size-first-step')).toBeNull()
  })

  it('asks for an app when none is chosen', async () => {
    h.projectId = null
    await open()
    expect(text()).toContain('see its weight')
  })
})

describe('Security holes in the dependencies', () => {
  const group = (status: string) => ({ groupKey: status, status, severity: 'error', scope: 'runtime' })

  it('open holes come before the sizes', async () => {
    h.holes = { available: true, lastRun: null, groups: [group('open'), group('dismissed')] }
    await open()
    const line = part('code-size-holes-link')!
    expect(host.querySelectorAll('[data-testid="code-size-holes-link"]')).toHaveLength(1)
    expect(line.textContent).toContain('1 package in your dependencies has known security holes')
    expect(line.querySelector('a')!.getAttribute('href')).toBe('/fullstack-audit#dependency-holes')
    expect(line.compareDocumentPosition(part('code-size-status')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('none open is a plain line after them', async () => {
    h.holes = { available: true, lastRun: null, groups: [group('dismissed')] }
    await open()
    const line = part('code-size-holes-link')!
    expect(line.getAttribute('data-problem')).toBeNull()
    expect(line.compareDocumentPosition(part('code-size-status')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  })
})
