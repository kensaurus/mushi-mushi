/**
 * @vitest-environment jsdom
 *
 * FILE: ScreensMap.overview.test.tsx
 * PURPOSE: The Screens overview lists what needs work first. A grid of tall
 *          tiles in path order, most of them "Not scored", hides the screens
 *          with the worst scores.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ScreensMap, type MapScreen } from './ScreensMap'
import type { UxScorecardRow } from '../../lib/uxScorecard'

function scored(key: string, label: string, overall: number, sameAs: string | null = null): MapScreen {
  const row = { key, label, overall, scores: {}, issues: [], history: [], sameAs, why: {} } as unknown as UxScorecardRow
  return { key, label, url: null, row }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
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
  // mushi-report: 88d27919-692f-4fa8-bd0a-f07d4f940756
  it('lists screens worst first, in groups whose counts filter the grid, with a list mode', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    const map = host.querySelector('[data-testid="screens-map"]')!
    const tileText = (name: string) => [...map.querySelectorAll('button')].filter((b) => !b.getAttribute('data-testid')?.startsWith('screens-group-')).map((b) => b.textContent ?? '')
    const names = tileText('')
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
    expect(map.textContent).toMatch(/Not scored \(1\)/)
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

  it('drops the filter when the selected group is gone', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    act(() => (host.querySelector('[data-testid="screens-group-unscored"]') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="screens-map"]')!.textContent).not.toContain('Alpha')
    const left = screens.filter((s) => s.key !== '/un')
    act(() => root.render(createElement(ScreensMap, { screens: left, focusKey: null, onFocus: () => {} })))
    expect(host.querySelector('[data-testid="screens-map"]')!.textContent).toContain('Alpha')
    expect(host.querySelector('[data-testid="screens-group-unscored"]')).toBeNull()
  })
})
