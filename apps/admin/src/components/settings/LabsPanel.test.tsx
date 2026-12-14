/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/settings/LabsPanel.test.tsx
 * PURPOSE: Settings › Labs lists every Lab from the registry with a named
 *          switch, and switching one on persists it and makes its "Open"
 *          link a real link to the Lab's page.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LabsPanel } from './LabsPanel'
import { LAB_FEATURES, LAB_GROUP_LABEL } from '../../lib/labs'

const storedLabs = (): string[] => JSON.parse(window.localStorage.getItem('mushi:labs') ?? '[]') as string[]

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  window.localStorage.removeItem('mushi:labs')
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.localStorage.removeItem('mushi:labs')
})

function render(Panel: typeof LabsPanel = LabsPanel): void {
  act(() => {
    root.render(createElement(MemoryRouter, null, createElement(Panel)))
  })
}

function switchFor(label: string): HTMLButtonElement {
  const el = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')).find(
    (b) => b.getAttribute('aria-label') === `${label} in the sidebar`,
  )
  if (!el) throw new Error(`no switch for "${label}"`)
  return el
}

describe('LabsPanel', () => {
  it('renders the intro, every group heading and every Lab with its own switch', () => {
    render()
    const text = container.textContent ?? ''
    expect(text).toContain('Switch a page on to pin it in your sidebar')
    expect(text).toContain('under Bugs, Fixes, Health or Settings')
    for (const heading of Object.values(LAB_GROUP_LABEL)) expect(text).toContain(heading)
    for (const f of LAB_FEATURES) {
      expect(text).toContain(f.label)
      expect(text).toContain(f.description)
      expect(switchFor(f.label).getAttribute('aria-checked')).toBe('false')
    }
    expect(container.querySelectorAll('button[role="switch"]')).toHaveLength(LAB_FEATURES.length)
  })

  // Console journeys 2026-10-27: To-do, Bug clusters, Pull requests, CI
  // runners and Code map read "Off" while they still worked. The switch
  // only decides the sidebar, so that is what it says.
  it('says where the page is listed, never that the page is off', () => {
    render()
    const row = container.querySelector('#lab-ci-runners') ?? switchFor('CI runners').closest('[id]')
    // 2026-11-18: an off row says nothing (the heading explains the switches); never "Off".
    expect(row?.textContent).not.toContain('Not in sidebar')
    expect(row?.textContent).not.toMatch(/Off/)
    act(() => switchFor('CI runners').click())
    expect((container.querySelector('#lab-ci-runners') ?? switchFor('CI runners').closest('[id]'))?.textContent).toContain('In sidebar')
    // labs.ts caches the set in memory: switch it back so the next test starts clean.
    act(() => switchFor('CI runners').click())
  })

  // ADR 0075 batch 2: To-do, Pull requests, Pipeline and Timeline are views
  // of Fixes now, so they have no Labs switch.
  it('has no switch for the pages that became views of Fixes', () => {
    render()
    const labels = Array.from(container.querySelectorAll('button[role="switch"]')).map((b) => b.getAttribute('aria-label'))
    for (const page of ['To-do', 'Pull requests', 'Pipeline', 'Fix progress', 'Timeline']) {
      expect(labels).not.toContain(`${page} in the sidebar`)
    }
  })

  it('links Open to the page whether or not the Lab is on (the switch only pins it to the sidebar)', () => {
    render()
    const open = () => container.querySelector<HTMLElement>('[data-testid="lab-open-bug-clusters"]')!
    expect(open().tagName).toBe('A')
    expect(open().getAttribute('href')).toBe('/graph')

    act(() => switchFor('Bug clusters').click())

    expect(storedLabs()).toContain('bug-clusters')
    expect(switchFor('Bug clusters').getAttribute('aria-checked')).toBe('true')
    expect(open().tagName).toBe('A')
    expect(open().getAttribute('href')).toBe('/graph')
    expect(JSON.parse(window.localStorage.getItem('mushi:labs') ?? '[]')).toEqual(['bug-clusters'])

    act(() => switchFor('Bug clusters').click())
    expect(storedLabs()).not.toContain('bug-clusters')
    expect(open().getAttribute('href')).toBe('/graph')
  })

  // Owner 2026-11-18: about twenty full-width rows became a compact grid.
  // The groups sit side by side from a container query on a wrapper (never on
  // the grid itself), one column below the breakpoint.
  it('lays the groups out as a compact grid of one-line rows', () => {
    render()
    const grid = container.querySelector('[data-testid="settings-labs"] [class="@container"] > div')!
    expect(grid.className).toContain('grid-cols-1')
    expect(grid.className).toContain('@2xl:grid-cols-2')
    expect(grid.querySelectorAll('section')).toHaveLength(Object.keys(LAB_GROUP_LABEL).length)
    // Each row is its group's list item, named by its switch.
    for (const f of LAB_FEATURES) expect(switchFor(f.label).closest('li')?.id).toBe(`lab-${f.id}`)
  })

  it('shows a Lab already on from a previous visit as on', async () => {
    window.localStorage.setItem('mushi:labs', JSON.stringify(['releases']))
    // A previous visit means a fresh page load: the Labs module reads storage
    // on its first use, so load it fresh instead of reusing this file's cache.
    vi.resetModules()
    const fresh = await import('./LabsPanel')
    render(fresh.LabsPanel)
    expect(switchFor('Releases').getAttribute('aria-checked')).toBe('true')
    expect(container.querySelector('a[href="/releases"]')).not.toBeNull()
  })
})
