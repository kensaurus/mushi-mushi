/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/nav/PlaceMenu.test.tsx
 * PURPOSE: The open step shows the pages of a normal day and folds the others behind a line that names two, and the dot walks one
 *          step, once, when a bug moved on since the last look (ADR 0176).
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BugCounts } from '../../lib/bugCounts'
import { DAY_PAGES, JOURNEY_STEPS, NAV_PARENTS, navParentOf, pageEntryFor, type NavParentId } from '../../lib/navRegistry'
import { NAV_CHILDREN, sidebarPlaces } from '../../lib/sidebarTree'
import { PlaceMenu, type MenuPlace } from './PlaceMenu'

const icon = () => null
const ALL: MenuPlace[] = sidebarPlaces({ isOperator: false, isSuperAdmin: false }, {}).map((p) => ({
  id: p.id,
  groups: p.groups.map((g) => ({ id: g.id, title: g.title, items: g.entries.map((e) => ({ label: e.label ?? e.path, path: e.path, icon, tip: '', description: '' }) as never) })),
}))

let root: Root
let box: HTMLDivElement
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.sessionStorage.clear()
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

function draw(here: NavParentId, { at = '/x', places = ALL, app = 'a', bugs = null as BugCounts | null, folds = false } = {}) {
  act(() => root.render(
    <MemoryRouter>
      <PlaceMenu places={places} here={here} isCurrent={(p) => p === at} after={() => null} onNavigate={() => {}} projectId={app} bugs={bugs} folds={folds} />
    </MemoryRouter>,
  ))
}
const more = () => box.querySelector<HTMLButtonElement>('[data-testid="nav-more"]')
const words = () => more()!.textContent!.replaceAll('\u00a0', ' ')
const pages = () => [...box.querySelectorAll('[id^="nav-place-"] a')].map((a) => a.getAttribute('href'))
const walker = () => box.querySelector('[data-testid="menu-walker"]')?.closest('li')?.getAttribute('data-menu-step') ?? null

describe('the pages of a step', () => {
  it('names day pages that are in their step, its first page always among them', () => {
    for (const step of JOURNEY_STEPS) {
      expect(DAY_PAGES[step], step).toContain(NAV_PARENTS[step].path)
      for (const p of DAY_PAGES[step]) expect(navParentOf(pageEntryFor(p)!), p).toBe(step)
    }
  })

  it('shows the day pages, and every other page of the step under "More", none lost', () => {
    draw('catch')
    expect(pages()).toEqual(['/reports'])
    // Two names say what is behind it; what it is stands in the name for a screen reader (ADR 0177).
    expect(words()).toMatch(/^More pages: Spam, Thank-you points and \d more$/)
    expect(more()!.getAttribute('aria-expanded')).toBe('false')
    act(() => more()!.click())
    expect(more()!.getAttribute('aria-expanded')).toBe('true')
    expect(box.querySelector(`#${more()!.getAttribute('aria-controls')}`)).not.toBeNull()
    const inMenu = ALL.find((p) => p.id === 'catch')!.groups.flatMap((g) => g.items.map((i) => i.path))
    expect([...pages()].sort()).toEqual([...inMenu].sort())
    expect(inMenu.every((p) => p === '/reports' || NAV_CHILDREN['/reports']!.includes(p))).toBe(true)
    act(() => more()!.click())
    expect(pages()).toEqual(['/reports'])
  })

  it('a page of "More" you are on stands over it, and the list stays shut until you open it', () => {
    draw('catch', { at: '/signals' })
    expect(pages()).toEqual(['/reports', '/signals'])
    expect(box.querySelector('a[href="/signals"]')!.getAttribute('aria-current')).toBe('page')
    expect(more()!.getAttribute('aria-expanded')).toBe('false')
    // The line counted six pages over five, with the sixth above it (2027-01-02). It names two and counts the rest.
    const shut = words()
    const said = Number(/\d+/.exec(shut)![0])
    act(() => more()!.click())
    expect(pages()).toHaveLength(said + 2 + 2)
    expect(pages().filter((p) => p === '/signals')).toHaveLength(1)
    // A press opens the line, it does not rename it (on Report by voice it became "Spam, Report by voice and 4 more").
    expect(words()).toBe(shut)
    // Opened by hand, it stays open while you go from page to page of the step.
    draw('catch', { at: '/notifications' })
    expect(more()!.getAttribute('aria-expanded')).toBe('true')
    draw('fix')
    expect(more()!.getAttribute('aria-expanded')).toBe('false')
  })

  it('never names the page you are on, and counts no rest when two pages are all', () => {
    draw('catch', { at: '/anti-gaming' })
    expect(words()).not.toContain('Spam')
    const three = ALL.map((p) => (p.id === 'catch' ? { ...p, groups: p.groups.map((g) => ({ ...g, items: g.items.filter((i) => ['/reports', '/anti-gaming', '/rewards'].includes(i.path)) })).filter((g) => g.items.length) } : p))
    draw('catch', { places: three })
    expect(words()).toBe('More pages: Thank-you points and Spam')
  })

  it('has no "More" where nothing or one page would be in it, and none in Settings', () => {
    draw('ship')
    expect(more()).toBeNull()
    expect(pages()).toEqual(['/releases', '/ops'])
    const two = ALL.map((p) => (p.id === 'catch' ? { ...p, groups: p.groups.map((g) => ({ ...g, items: g.items.filter((i) => ['/reports', '/signals'].includes(i.path)) })).filter((g) => g.items.length) } : p))
    draw('catch', { places: two })
    expect(more()).toBeNull()
    expect(pages()).toEqual(['/reports', '/signals'])
    draw('settings')
    expect(more()).toBeNull()
  })
})

describe('what a step is for', () => {
  const says = () => JOURNEY_STEPS.map((step) => box.querySelector(`[data-place-row="${step}"]`)!.firstElementChild!.textContent!.includes(NAV_PARENTS[step].say!))

  it('stands under every step, open or closed, on Home and in the phone\u2019s menu', () => {
    for (const here of ['home', 'catch', 'settings'] as const) {
      draw(here)
      expect(says(), here).toEqual([true, true, true, true, true])
    }
    draw('catch', { folds: true })
    act(() => box.querySelector<HTMLButtonElement>('[data-testid="nav-place-toggle-catch"]')!.click())
    expect(says()).toEqual([true, true, true, true, true])
  })
})

describe('the dot on the line', () => {
  const bugs = (over: Partial<BugCounts> = {}): BugCounts => ({ open: 3, fixing: 0, live: 8, confirmed: 0, days: 30, ...over })

  it('walks once from the step before, when a bug moved since the last look', () => {
    draw('catch', { bugs: bugs() })
    expect(walker()).toBeNull()
    draw('catch', { bugs: bugs({ open: 2, fixing: 1 }) })
    expect(walker()).toBe('catch')
    // jsdom knows only the prefixed name.
    act(() => ['animationend', 'webkitAnimationEnd'].forEach((name) => box.querySelector('[data-testid="menu-walker"]')?.dispatchEvent(new Event(name, { bubbles: true }))))
    expect(walker()).toBeNull()
    draw('fix', { bugs: bugs({ open: 2, fixing: 1 }) })
    expect(walker()).toBeNull()
  })

  it('does not walk when the page or the menu is opened again, and does when a bug moved while the menu was away', () => {
    draw('catch', { bugs: bugs() })
    act(() => root.unmount())
    root = createRoot(box)
    draw('catch', { bugs: bugs() })
    expect(walker()).toBeNull()
    act(() => root.unmount())
    root = createRoot(box)
    draw('catch', { bugs: bugs({ live: 9 }) })
    expect(walker()).toBe('check')
  })

  it('never walks for another app, and a count that failed is not a change', () => {
    draw('catch', { bugs: bugs() })
    draw('catch', { app: 'b', bugs: bugs({ fixing: 5, live: 20 }) })
    expect(walker()).toBeNull()
    draw('catch', { app: 'a', bugs: bugs({ live: null }) })
    draw('catch', { app: 'a', bugs: bugs() })
    expect(walker()).toBeNull()
    draw('catch', { app: 'a', bugs: bugs({ live: 9, confirmed: 1 }) })
    expect(walker()).toBe('ship')
    draw('catch', { app: 'b', bugs: bugs({ fixing: 5, live: 20 }) })
    expect(walker()).toBeNull()
  })
})
