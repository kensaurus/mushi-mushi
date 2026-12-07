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

function scored(key: string, label: string, overall: number): MapScreen {
  const row = { key, label, overall, scores: {}, issues: [], history: [], sameAs: null, why: {} } as unknown as UxScorecardRow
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
  { key: '/un', label: 'Unscored page', url: null, row: null, budgetLeft: true },
]

describe('Screens overview order', () => {
  // mushi-report: 88d27919-692f-4fa8-bd0a-f07d4f940756
  it('lists screens worst first, in groups whose counts filter the grid, with a list mode', () => {
    act(() => root.render(createElement(ScreensMap, { screens, focusKey: null, onFocus: () => {} })))
    const map = host.querySelector('[data-testid="screens-map"]')!
    const buttons = [...map.querySelectorAll('button')].map((b) => b.textContent ?? '')
    const zeta = buttons.findIndex((t) => t.includes('Zeta'))
    const alpha = buttons.findIndex((t) => t.includes('Alpha'))
    expect(zeta).toBeGreaterThanOrEqual(0)
    expect(zeta).toBeLessThan(alpha)
    const needs = host.querySelector('[data-testid="screens-group-needsWork"]')
    expect(needs?.textContent).toMatch(/Needs work/)
    expect(needs?.textContent).toMatch(/1/)
    expect(map.textContent).toMatch(/Not scored \(1\)/)
    expect(map.textContent).not.toMatch(/budget ran out/)
    act(() => (needs as HTMLButtonElement).click())
    const filtered = [...host.querySelectorAll('[data-testid="screens-map"] button')].map((b) => b.textContent ?? '')
    expect(filtered.some((t) => t.includes('Zeta'))).toBe(true)
    expect(filtered.some((t) => t.includes('Alpha'))).toBe(false)
    const list = [...host.querySelectorAll('button')].find((b) => b.textContent === 'List')
    expect(list).toBeTruthy()
    act(() => list!.click())
    expect(host.querySelector('[data-layout="list"]')).toBeTruthy()
    const sort = host.querySelector('select[aria-label="Sort screens"]') as HTMLSelectElement
    expect(sort.value).toBe('worst')
  })
})
