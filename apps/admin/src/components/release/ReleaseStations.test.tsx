/**
 * @vitest-environment jsdom
 */

/**
 * Each station showed its count over "N stuck": "39" over "39 stuck" said the
 * number twice on Home, Fixes and Pipeline (console sweep, 2026-10-28).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReleaseStations } from './ReleaseStations'
import type { ReleaseStation } from '../../lib/releaseStations'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const stations: ReleaseStation[] = [
  { id: 'fix', label: 'Drafted', count: 39, stuck: 39 },
  { id: 'ci', label: 'Reviewed', count: 6, stuck: 2 },
  { id: 'merged', label: 'Merged', count: 4, stuck: 0 },
]

describe('ReleaseStations', () => {
  it('says "all stuck" when every one is, and the share when only some are; never "need you" (2026-12-01)', () => {
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(ReleaseStations, { stations, href: '/fixes' })))
    })
    const items = Array.from(container.querySelectorAll('li')).map((li) => li.textContent)
    expect(items[0]).toBe('39Draftedall stuck')
    expect(items[1]).toBe('6Reviewed2 stuck')
    expect(items[2]).toBe('4Merged')
    expect(container.textContent).not.toMatch(/need you/)
    expect(container.querySelector('a')?.getAttribute('aria-label')).toBe('Drafted: 39, all stuck')
  })

  // J8b: a fix run that ended without a PR is failed, its own word, never "stuck".
  it('says "failed" for failed fix runs, apart from stuck ones', () => {
    const withFailed: ReleaseStation[] = [
      { id: 'fix', label: 'Being written or reviewed', count: 1, stuck: 0, failed: 1 },
      { id: 'ci', label: 'CI', count: 3, stuck: 1, failed: 2 },
    ]
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(ReleaseStations, { stations: withFailed, href: '/fixes' })))
    })
    const items = Array.from(container.querySelectorAll('li')).map((li) => li.textContent)
    // ADR 0131 N4: the number is the work at the step; the failed runs are named apart, so
    // "19 Being written or reviewed" no longer counted 18 that stopped (yen-yen, 2026-12-08).
    expect(items[0]).toBe('0Being written or reviewed1 failed')
    expect(items[0]).not.toMatch(/stuck/)
    expect(items[1]).toBe('1CIall stuck · 2 failed')
    expect(container.querySelectorAll('a')[1].getAttribute('aria-label')).toBe('CI: 1, all stuck · 2 failed')
  })
})
