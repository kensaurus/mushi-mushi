/**
 * @vitest-environment jsdom
 *
 * The phone app rail on Manage apps > Your apps scrolls inside its own box. Its chips hold
 * favicons with sr-only labels (position: absolute); without `relative` on the scroller the
 * last label escaped it and the whole 390 page scrolled sideways (round 3, 2026-11-19).
 * jsdom cannot measure layout, so the class that decides it is the regression check.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProjectFolderTabRail, stuckSummary } from './ProjectFolderTabRail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const project = (i: number) => ({
  id: `p${i}`,
  name: `App ${i}`,
  slug: `app-${i}`,
  report_count: i,
  active_key_count: 1,
  api_keys: [],
})

describe('ProjectFolderTabRail', () => {
  it('keeps the phone rail a positioned scroller, so sr-only labels stay inside it', () => {
    act(() =>
      root.render(
        createElement(MemoryRouter, null, createElement(ProjectFolderTabRail, { projects: Array.from({ length: 10 }, (_, i) => project(i)), activeId: 'p0', onSelect: () => {} })),
      ),
    )
    const rail = host.querySelector('[data-testid="projects-app-rail"]')!
    const cls = rail.className.split(/\s+/)
    expect(cls).toContain('relative')
    expect(cls).toContain('overflow-x-auto')
    expect(cls).toContain('min-w-0')
    expect(rail.querySelectorAll('button')).toHaveLength(10)
  })
})

// Round 3: "Auto-fix stopped on N reports" sat on 8 of 10 rows; the rail says it once per kind.
describe('stuckSummary', () => {
  const stuck = (n: number) => ({ pdca_bottleneck: 'do' as const, pdca_bottleneck_label: `${n} reports still unfixed after an auto-fix attempt`, pdca_bottleneck_count: n })
  it('groups the stuck apps into one line per kind', () => {
    expect(stuckSummary([stuck(10), stuck(39), stuck(3), { pdca_bottleneck: null, pdca_bottleneck_label: null, pdca_bottleneck_count: null }])).toEqual(['Auto-fix stopped on 3 apps'])
    expect(stuckSummary([])).toEqual([])
  })

  it('marks each stuck row with a dot and two words, not the sentence', () => {
    act(() =>
      root.render(
        createElement(MemoryRouter, null, createElement(ProjectFolderTabRail, { projects: [{ ...project(1), ...stuck(10) }, project(2)], activeId: 'p1', onSelect: () => {} })),
      ),
    )
    const rail = host.querySelector('[data-testid="projects-app-rail"]')!
    expect(rail.querySelectorAll('[data-testid="project-rail-stuck"]')).toHaveLength(1)
    const visible = rail.cloneNode(true) as HTMLElement
    visible.querySelectorAll('.sr-only').forEach((n) => n.remove())
    expect(visible.textContent).not.toContain('Auto-fix stopped')
    // The state in words beside the dot (Screens check 2026-12-05: "App-list status relies on colored dots").
    expect(visible.querySelector('[data-testid="project-rail-stuck"]')!.textContent).toBe('fix stopped')
    expect(host.querySelector('[data-testid="projects-rail-stuck-summary"]')?.textContent).toBe('Auto-fix stopped on 1 app')
    // One line says what needs you: "fix stopped" beside "Not connected", not each on its own line.
    for (const mark of host.querySelectorAll('[data-testid="project-rail-stuck"]')) {
      const line = (mark.parentElement?.textContent ?? '').replace(mark.textContent ?? '', '')
      expect(line).toBe('Not connected')
    }
  })
})

// Owner, 2026-12-04: each row was four lines of small monospace (repo, file count, plan, SDK
// version, trend) that wrapped in the 224 px rail. A row is the name, its reports, and what needs you.
describe('rail row content', () => {
  const busy = {
    ...project(7),
    name: 'help her take photo',
    report_count: 159,
    primary_repo: { repo_url: 'https://github.com/acme/help-her-take-photo' },
    indexed_file_count: 263,
    plan_tier: 'pro',
    sdk_status: 'up-to-date' as const,
    sdk_version: '0.26.1',
    trend_7d: { direction: 'up' as const, delta: 2, last7d: 9 },
  }

  it('shows the name and report count, not the repo, plan, version, file count or trend', () => {
    act(() =>
      root.render(
        createElement(MemoryRouter, null, createElement(ProjectFolderTabRail, { projects: [busy], activeId: 'p7', onSelect: () => {} })),
      ),
    )
    const text = host.textContent ?? ''
    expect(text).toContain('help her take photo')
    expect(text).toContain('159 reports')
    for (const gone of ['acme/help-her-take-photo', 'v0.26.1', '263 idx', 'pro', '+2']) expect(text).not.toContain(gone)
    expect(host.querySelector('.font-mono')).toBeNull()
  })

  it('adds a second line only for what needs you', () => {
    act(() =>
      root.render(
        createElement(MemoryRouter, null, createElement(ProjectFolderTabRail, { projects: [{ ...busy, open_critical: 1 }], activeId: 'p7', onSelect: () => {} })),
      ),
    )
    expect(host.textContent).toContain('1 critical')
  })
})
