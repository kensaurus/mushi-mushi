/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/settings/SidebarPagesPanel.test.tsx
 * PURPOSE: "Choose sidebar pages" (ADR 0148) lists each optional page this account may open, under
 *          the same heading as its sidebar group, with a named switch; switching one off hides its
 *          row and keeps its Open link. A builder gets no switch for an operator page (the Labs list
 *          showed SQL query and Processing jobs to everyone, owner review 2026-12-18).
 */

import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NAV_GROUPS, NAV_PARENTS, NAV_REGISTRY } from '../../lib/navRegistry'
import { OPTIONAL_PAGES } from '../../lib/sidebarPages'

const viewer = vi.hoisted(() => ({ isOperator: true, isSuperAdmin: false }))
vi.mock('../../lib/useEntitlements', () => ({
  useEntitlements: () => ({ ...viewer, has: () => true, loading: false }),
}))
vi.mock('../../lib/supabase', () => ({ supabase: { auth: { updateUser: async () => ({ data: null, error: null }) } } }))

const KEY = 'mushi:sidebar-pages'
const stored = (): Record<string, boolean> => JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Record<string, boolean>
const entryOf = (path: string) => NAV_REGISTRY.find((e) => e.path === path)!

let container: HTMLDivElement
let root: Root
let Panel: ComponentType

beforeEach(async () => {
  window.localStorage.clear()
  viewer.isOperator = true
  viewer.isSuperAdmin = false
  // Each test is a fresh page load: the store reads storage on first use.
  vi.resetModules()
  Panel = (await import('./SidebarPagesPanel')).SidebarPagesPanel
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.localStorage.clear()
})

function render(): void {
  act(() => {
    root.render(createElement(MemoryRouter, null, createElement(Panel)))
  })
}

function switches(): string[] {
  return Array.from(container.querySelectorAll('button[role="switch"]')).map((b) => b.getAttribute('aria-label') ?? '')
}

function switchFor(label: string): HTMLButtonElement {
  const el = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')).find(
    (b) => b.getAttribute('aria-label') === `${label} in the sidebar`,
  )
  if (!el) throw new Error(`no switch for "${label}"`)
  return el
}

describe('Choose sidebar pages', () => {
  it('says what a switch does in plain words', () => {
    render()
    const text = container.textContent ?? ''
    expect(text).toContain('Choose sidebar pages')
    expect(text).toContain('Switch a page off to hide it from the sidebar.')
    expect(text).toContain('It still opens from ⌘K and by link.')
    expect(text).not.toMatch(/\bLabs\b|\bpin\b/i)
  })

  it('gives an operator a switch for every optional page, named as the registry names it', () => {
    render()
    expect(switches().sort()).toEqual(OPTIONAL_PAGES.map((p) => `${entryOf(p.path).label} in the sidebar`).sort())
  })

  it('heads each page with its own sidebar group, so the two cannot disagree', () => {
    render()
    for (const p of OPTIONAL_PAGES) {
      const entry = entryOf(p.path)
      const group = NAV_GROUPS.find((g) => g.id === entry.navGroup)!
      const heading = group.title ? `${NAV_PARENTS[group.parent].title} › ${group.title}` : NAV_PARENTS[group.parent].title
      const section = switchFor(entry.label).closest('section')!
      expect(section.querySelector('h3')?.textContent, p.id).toBe(heading)
    }
  })

  it('gives a builder no switch for an operator page', () => {
    viewer.isOperator = false
    render()
    const operatorLabels = OPTIONAL_PAGES.map((p) => entryOf(p.path)).filter((e) => e.operatorOnly).map((e) => `${e.label} in the sidebar`)
    expect(operatorLabels.length).toBeGreaterThan(0)
    for (const label of operatorLabels) expect(switches()).not.toContain(label)
    for (const word of ['SQL query', 'Processing jobs', 'AI prompts', 'Agent skills', 'CI runners', 'Operator']) {
      expect(container.textContent, word).not.toContain(word)
    }
    // The builder's own optional pages are all still there.
    expect(switches()).toContain('Same bug, many reports in the sidebar')
    expect(switches()).toContain('Thank-you points in the sidebar')
  })

  it('starts with every page shown except Report by voice and Draft and review rounds', () => {
    render()
    for (const p of OPTIONAL_PAGES) {
      const label = entryOf(p.path).label
      expect(switchFor(label).getAttribute('aria-checked'), p.id).toBe(p.defaultHidden ? 'false' : 'true')
    }
  })

  it('hides a page when switched off, says so on that row only, and keeps its Open link', () => {
    render()
    const open = () => container.querySelector<HTMLElement>('[data-testid="sidebar-page-open-bug-clusters"]')!
    expect(open().getAttribute('href')).toBe('/graph')
    expect(container.querySelector('#sidebar-page-bug-clusters')?.textContent).not.toContain('Hidden from the sidebar')

    act(() => switchFor('Same bug, many reports').click())

    expect(stored()).toEqual({ 'bug-clusters': false })
    expect(switchFor('Same bug, many reports').getAttribute('aria-checked')).toBe('false')
    expect(container.querySelector('#sidebar-page-bug-clusters')?.textContent).toContain('Hidden from the sidebar')
    expect(open().getAttribute('href')).toBe('/graph')

    act(() => switchFor('Same bug, many reports').click())
    expect(stored()).toEqual({})
  })

  it('shows a page kept by a previous visit, including an old Labs pin', async () => {
    window.localStorage.setItem('mushi:labs', JSON.stringify(['voice-reports']))
    render()
    expect(switchFor('Report by voice').getAttribute('aria-checked')).toBe('true')
  })

  // Owner 2026-11-18: a compact grid of one-line rows, the groups side by side from a container
  // query on a wrapper (never on the grid itself), one column below the breakpoint.
  it('lays the groups out as a compact grid of one-line rows', () => {
    render()
    const grid = container.querySelector('[data-testid="settings-sidebar-pages"] [class="@container"] > div')!
    expect(grid.className).toContain('grid-cols-1')
    expect(grid.className).toContain('@2xl:grid-cols-2')
    for (const p of OPTIONAL_PAGES) expect(switchFor(entryOf(p.path).label).closest('li')?.id).toBe(`sidebar-page-${p.id}`)
  })
})
