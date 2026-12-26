/**
 * @vitest-environment jsdom
 *
 * FILE: ScreensMap.overview.test.tsx
 * PURPOSE: The Screens overview lists what needs work first. A grid of tall
 *          tiles in path order, most of them "Not scored", hides the screens
 *          with the worst scores.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScreensMap, type MapScreen } from './ScreensMap'
import type { UxScorecardRow } from '../../lib/uxScorecard'

function scored(key: string, label: string, overall: number, sameAs: string | null = null): MapScreen {
  const row = { key, label, overall, scores: {}, issues: [], history: [], sameAs, why: {} } as unknown as UxScorecardRow
  return { key, label, url: null, row }
}

let host: HTMLDivElement
let root: Root
const originalScroll = Element.prototype.scrollIntoView
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // jsdom has no scrollIntoView. Opening a screen scrolls its review into view.
  Element.prototype.scrollIntoView = () => {}
  window.history.replaceState(null, '', '/')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  window.history.replaceState(null, '', '/')
  Element.prototype.scrollIntoView = originalScroll
})

const screens: MapScreen[] = [
  scored('/alpha', 'Alpha', 9),
  scored('/mid', 'Mid', 5),
  scored('/zeta', 'Zeta', 2),
  scored('/low', 'Low', 3),
  // A duplicate of a low score must not join Needs work or lead the list.
  scored('/copy', 'Copy', 1, '/zeta'),
  { key: '/un', label: 'Unscored page', url: null, row: null, budgetLeft: true },
]

describe('Screens overview order', () => {
  // mushi-report: 24622a75-10f5-44b0-b14b-3490d99012d6
  it('starts every group closed, scored screens included', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    for (const id of ['needsWork', 'ok', 'good', 'same']) {
      const folder = host.querySelector(`[data-testid="screens-group-section-${id}"]`) as HTMLDetailsElement | null
      expect(folder).toBeTruthy()
      expect(folder!.open).toBe(false)
    }
    const needs = host.querySelector('[data-testid="screens-group-section-needsWork"]') as HTMLDetailsElement
    act(() => needs.querySelector('summary')!.click())
    expect(needs.open).toBe(true)
  })

  // mushi-report: 88d27919-692f-4fa8-bd0a-f07d4f940756
  it('lists screens worst first, in groups whose counts filter the grid, with a list mode', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    const map = host.querySelector('[data-testid="screens-map"]')!
    const names = [...map.querySelectorAll('button')].filter((b) => !b.getAttribute('data-testid')?.startsWith('screens-group-')).map((b) => b.textContent ?? '')
    const zeta = names.findIndex((t) => t.includes('Zeta'))
    const low = names.findIndex((t) => t.includes('Low'))
    const alpha = names.findIndex((t) => t.includes('Alpha'))
    expect(zeta).toBeGreaterThanOrEqual(0)
    expect(zeta).toBeLessThan(low)
    expect(low).toBeLessThan(alpha)
    const needs = host.querySelector('[data-testid="screens-group-needsWork"]')
    expect(needs?.textContent).toMatch(/Needs work/)
    expect(needs?.textContent).toContain('2')
    expect(needs?.textContent).not.toContain('3')
    // Every group's count reads the same way: "Not scored 1", never "Not scored (1)".
    const unscored = host.querySelector('[data-testid="screens-group-unscored"]')
    expect(unscored?.textContent).toMatch(/Not scored\s*1/)
    expect(map.textContent).not.toMatch(/Not scored \(/)
    // A closed group shows that it opens: a chevron in its summary.
    expect(host.querySelector('[data-testid="screens-group-section-unscored"] summary svg')).toBeTruthy()
    expect(map.textContent).not.toMatch(/budget ran out/)
    const list = [...host.querySelectorAll('button')].find((b) => b.textContent === 'List')
    expect(list).toBeTruthy()
    expect(map.querySelector('[class*="aspect-"]')).toBeTruthy()
    act(() => list!.click())
    expect(map.querySelector('[class*="aspect-"]')).toBeNull()
    expect([...map.querySelectorAll('button')].some((b) => b.textContent?.includes('Zeta'))).toBe(true)
    act(() => (host.querySelector('[data-testid="screens-group-unscored"]') as HTMLButtonElement).click())
    const folder = [...map.querySelectorAll('details')].find((d) => d.textContent?.includes('Unscored page')) as HTMLDetailsElement
    expect(folder.open).toBe(true)
    expect([...map.querySelectorAll('button')].some((b) => b.textContent?.includes('Alpha'))).toBe(false)
    const sort = host.querySelector('select[aria-label="Sort screens"]') as HTMLSelectElement
    expect(sort.value).toBe('worst')
  })

  it('a filter that hides the open screen closes it; a new score that moves it does not', () => {
    const onFocus = vi.fn()
    const show = (list: MapScreen[]) => act(() => root.render(createElement(ScreensMap, { screens: list, focusKey: '/zeta', onFocus })))
    show(screens)
    act(() => (host.querySelector('[data-testid="screens-group-needsWork"]') as HTMLButtonElement).click())
    show(screens.map((s) => (s.key === '/zeta' ? scored('/zeta', 'Zeta', 9) : s)))
    expect(onFocus).not.toHaveBeenCalled()
    act(() => (host.querySelector('[data-testid="screens-group-unscored"]') as HTMLButtonElement).click())
    expect(onFocus).toHaveBeenCalledWith(null)
  })

  it('drops the filter when the selected group is gone', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    act(() => (host.querySelector('[data-testid="screens-group-unscored"]') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="screens-map"]')!.textContent).not.toContain('Alpha')
    const left = screens.filter((s) => s.key !== '/un')
    act(() => root.render(createElement(ScreensMap, { screens: left, focusKey: null, onFocus: () => {} })))
    expect(host.querySelector('[data-testid="screens-map"]')!.textContent).toContain('Alpha')
    expect(host.querySelector('[data-testid="screens-group-unscored"]')).toBeNull()
  })

  it('keeps a filtered group closed after the filter is cleared, unless the person opened it', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    const chip = () => host.querySelector('[data-testid="screens-group-unscored"]') as HTMLButtonElement
    const folder = () => [...host.querySelectorAll('details')].find((d) => d.textContent?.includes('Not scored')) as HTMLDetailsElement
    expect(folder().open).toBe(false)
    act(() => chip().click())
    expect(chip().getAttribute('aria-pressed')).toBe('true')
    expect(folder().open).toBe(true)
    // Browsers fire `toggle` when the open attribute changes. jsdom does not, so the
    // test fires it: that event is what records the chip's open as the person's choice.
    act(() => folder().dispatchEvent(new Event('toggle', { bubbles: true })))
    act(() => chip().click())
    expect(chip().getAttribute('aria-pressed')).toBe('false')
    // The chip opened the group. Clearing it puts the group back. The person never chose to leave it open.
    expect(folder().open).toBe(false)
    expect(host.querySelector('[data-testid="screens-map"]')!.textContent).toContain('Alpha')

    act(() => folder().querySelector('summary')!.click())
    expect(folder().open).toBe(true)
    act(() => chip().click())
    act(() => chip().click())
    expect(folder().open).toBe(true)
  })

  it('draws a small tile for an open group that has no score while Tiles is chosen', () => {
    const mixed: MapScreen[] = [
      ...screens,
      { key: '/miss', label: 'Missed', url: 'https://x/m.png', row: null, notReached: 'cheezu://miss' },
      { key: '/home2', label: 'Home two', url: 'https://x/h.png', row: null, looksLikeHome: true },
    ]
    act(() => root.render(createElement(ScreensMap, { screens: mixed, focusKey: null, onFocus: () => {} })))
    const folders = () => [...host.querySelectorAll('details')] as HTMLDetailsElement[]
    expect(folders().every((d) => !d.open)).toBe(true)
    for (const name of ['Unscored page', 'Copy', 'Missed', 'Home two']) {
      const folder = folders().find((d) => d.textContent?.includes(name))!
      act(() => folder.querySelector('summary')!.click())
      const tile = [...folder.querySelectorAll('button')].find((b) => b.textContent?.includes(name))!
      expect(tile.getAttribute('data-tile')).toBe('compact')
      expect(tile.querySelector('[class*="aspect-"]')).toBeNull()
      expect(tile.closest('ul')!.getAttribute('data-layout')).toBe('tiles')
      expect(tile.closest('ul')!.className).not.toContain('flex-col')
    }
    const zeta = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Zeta'))!
    expect(zeta.querySelector('[class*="aspect-"]')).toBeTruthy()
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'List')!.click())
    const row = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Unscored page'))!
    expect(row.getAttribute('data-tile')).toBeNull()
    expect(row.closest('ul')!.getAttribute('data-layout')).toBe('list')
  })

  it('gives a list row a 44 px target on a touch screen', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'List')!.click())
    const row = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Zeta'))!
    expect(row.className).toContain('pointer-coarse:min-h-11')
  })

  it('shows the pictures of a closed group small, each one a way to its screen, and not twice when it opens', () => {
    const onFocus = vi.fn()
    const shots = screens.map((s) => ({ ...s, url: s.key === '/low' ? null : `https://x${s.key}.png` }))
    act(() => root.render(createElement(ScreensMap, { screens: shots, focusKey: null, onFocus })))
    const small = () => [...host.querySelectorAll('[data-testid="screens-group-pictures"]')]
    // Needs work, OK and Good. A group with no score keeps its small tiles and gets no pictures.
    expect(small().map((ul) => [...ul.querySelectorAll('img')].map((i) => i.alt))).toEqual([['Zeta'], ['Mid'], ['Alpha']])
    act(() => small()[0]!.querySelector('button')!.click())
    expect(onFocus).toHaveBeenCalledWith('/zeta')
    act(() => (host.querySelector('[data-testid="screens-group-section-needsWork"] summary') as HTMLElement).click())
    expect(small()).toHaveLength(2)
  })

  it('sorts with the console select, not a raw one', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    const sort = host.querySelector('select[aria-label="Sort screens"]')
    // SelectField, named for screen readers; no visible label, so the control row lines up (each option says what it sorts by).
    expect(sort?.closest('label')).toBeTruthy()
    expect([...(sort as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Worst first', 'By name', 'By area'])
    expect(sort?.className).toContain('w-full')
  })

  it('keeps a level-two heading for each scored group, and a heading link or a hash opens and scrolls to it', () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    for (const [id, label] of [
      ['needsWork', 'Needs work'],
      ['ok', 'OK with problems'],
      ['good', 'Good'],
    ] as const) {
      const heading = host.querySelector(`#screens-group-${id}-heading`)
      expect(heading?.tagName).toBe('H2')
      expect(heading?.closest('summary')).toBeNull()
      expect(heading?.closest('details')).toBeNull()
      // The heading comes before the disclosure in the document, so heading navigation reaches the group.
      expect(heading?.parentElement?.firstElementChild).toBe(heading)
      expect(heading?.parentElement?.querySelector('summary')).toBeTruthy()
      const link = heading?.querySelector('a')
      expect(link?.getAttribute('href')).toBe(`#screens-group-${id}-heading`)
      expect(link?.textContent).toBe(label)
      expect((host.querySelector(`[data-testid="screens-group-section-${id}"]`) as HTMLDetailsElement).open).toBe(false)
    }
    // Groups with no score were already disclosures. They do not grow a heading.
    expect(host.querySelector('[data-testid="screens-group-section-unscored"] h2')).toBeNull()
    expect(host.querySelector('#screens-group-unscored-heading')).toBeNull()
    expect(host.querySelector('#screens-group-same-heading')).toBeNull()

    scrolled.mockClear()
    const needsLink = host.querySelector('#screens-group-needsWork-heading a') as HTMLAnchorElement
    act(() => needsLink.click())
    const needs = host.querySelector('[data-testid="screens-group-section-needsWork"]') as HTMLDetailsElement
    expect(needs.open).toBe(true)
    expect(window.location.hash).toBe('#screens-group-needsWork-heading')
    expect(scrolled.mock.contexts[0]).toBe(host.querySelector('#screens-group-needsWork-heading'))
    expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
    // The hash does not pin the group. The disclosure still closes it.
    act(() => needs.querySelector('summary')!.click())
    expect(needs.open).toBe(false)

    scrolled.mockClear()
    window.history.replaceState(null, '', '/screens#screens-group-ok')
    act(() => window.dispatchEvent(new HashChangeEvent('hashchange')))
    const ok = host.querySelector('[data-testid="screens-group-section-ok"]') as HTMLDetailsElement
    expect(ok.open).toBe(true)
    expect(scrolled.mock.contexts[0]).toBe(host.querySelector('#screens-group-ok-heading'))
  })

  it('opens and scrolls to a scored group named in the hash on load', () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    window.history.replaceState(null, '', '/screens#screens-group-good-heading')
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    expect((host.querySelector('[data-testid="screens-group-section-good"]') as HTMLDetailsElement).open).toBe(true)
    expect((host.querySelector('[data-testid="screens-group-section-needsWork"]') as HTMLDetailsElement).open).toBe(false)
    expect(scrolled.mock.contexts[0]).toBe(host.querySelector('#screens-group-good-heading'))
  })

  it('says when a filter, an open screen, or a selected finding holds a scored group open', () => {
    const withFinding = screens.map((s) => (s.key === '/zeta' && s.row ? { ...s, row: { ...s.row, issues: [{ causeKey: 'ux:copy:x' }] } as UxScorecardRow } : s))
    act(() => root.render(createElement(ScreensMap, { screens: withFinding, focusKey: null, onFocus: () => {} })))
    const chip = host.querySelector('[data-testid="screens-group-needsWork"]') as HTMLButtonElement
    act(() => chip.click())
    const note = () => host.querySelector('[data-testid="screens-group-held-needsWork"]')
    const summary = () => host.querySelector('[data-testid="screens-group-section-needsWork"] summary') as HTMLElement
    const details = () => host.querySelector('[data-testid="screens-group-section-needsWork"]') as HTMLDetailsElement
    expect(note()?.textContent).toBe('Stays open while the Needs work filter is on. Select Needs work again to close it.')
    expect(summary().getAttribute('aria-disabled')).toBe('true')
    expect(summary().className).toContain('cursor-default')
    act(() => summary().click())
    expect(details().open).toBe(true)
    act(() => chip.click())
    expect(details().open).toBe(false)
    expect(note()).toBeNull()

    act(() => root.render(createElement(ScreensMap, { screens: withFinding, focusKey: '/zeta', onFocus: () => {} })))
    expect(note()?.textContent).toBe('Stays open while a screen in it is open. Close that screen to close it.')
    act(() => summary().click())
    expect(details().open).toBe(true)

    act(() => chip.click())
    expect(note()?.textContent).toBe('Stays open while the Needs work filter is on and a screen in it is open. Select Needs work again and close that screen to close it.')
    act(() => chip.click())

    act(() => root.render(createElement(ScreensMap, { screens: withFinding, focusKey: null, focusFinding: 'ux:copy:x', onFocus: () => {} })))
    expect(note()?.textContent).toBe('Stays open while a finding in it is selected. Clear that finding to close it.')
    act(() => summary().click())
    expect(details().open).toBe(true)
  })

  it('says the capture tried the link and landed on another screen', () => {
    Element.prototype.scrollIntoView = () => {}
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ScreensMap.tsx'), 'utf8')
    expect(src).toContain('The deep link the capture tried')
    const missed: MapScreen = { key: '/cam', label: 'Camera', url: null, row: null, notReached: 'cheezu://camera' }
    act(() => root.render(createElement(ScreensMap, { screens: [missed], focusKey: '/cam', onFocus: () => {} })))
    expect(host.querySelector('[data-testid="screen-not-reached"]')!.textContent).toBe(
      "Didn't reach this screen: the capture tried cheezu://camera and landed on another screen. It has no score and is not counted in the numbers above.",
    )
  })
})
