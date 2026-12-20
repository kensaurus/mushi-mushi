/**
 * @vitest-environment jsdom
 */

/**
 * The Signals tab's 30-day strip per screen (owner's North Star UI spec, 2026-12-14, §3.5, T10):
 * a day nobody watched looks different from a watched, quiet day in shape and in words, not only
 * in colour; the right edge says "N of M watched days" (r4 P2-11), never a percentage; a strip that could not be
 * read says so instead of drawing nothing.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SignalHeatStripView } from './SignalHeatStrip'
import { comprehensionProblems } from '../../lib/comprehension'
import type { SignalHeatData } from '../../lib/signalHeat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.parse('2026-12-14T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString()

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

async function render(heat: SignalHeatData | null) {
  await act(async () => {
    root.render(createElement(SignalHeatStripView, { heat, now: NOW, timeZone: 'UTC' }))
  })
}

const heat: SignalHeatData = {
  windowDays: 30,
  moreScreens: 3,
  capped: false,
  rows: [
    { kind: 'screen', route: '/practice', measured: [daysAgo(1)], signals: [[daysAgo(20), 1], [daysAgo(9), 4]] },
    { kind: 'screen', route: '/fixes', measured: [daysAgo(2), daysAgo(1)], signals: [] },
  ],
}

const rows = () => Array.from(container.querySelectorAll<HTMLElement>('[data-testid="mushi-signal-heat-row"]'))
const cell = (row: HTMLElement, day: string) => row.querySelector<HTMLElement>(`[title^="${day}:"]`)!

describe('SignalHeatStripView', () => {
  it('a not-measured day and a measured zero differ in shape, state and words (T10)', async () => {
    await render(heat)
    const fixes = rows()[1]!
    const notWatched = cell(fixes, '1 Dec')
    const quiet = cell(fixes, '13 Dec')
    expect(notWatched.dataset.state).toBe('not_measured')
    expect(quiet.dataset.state).toBe('zero')
    // Shape, not only colour: a short dash against a solid cell (ADR 0147).
    expect(notWatched.className.split(' ')).toContain('h-px')
    expect(quiet.className.split(' ')).toContain('h-5')
    expect(quiet.className.split(' ')).not.toContain('h-px')
    expect(notWatched.title).toBe('1 Dec: Not measured')
    expect(quiet.title).toBe('13 Dec: Measured, none')
  })

  it('says each row in a sentence and counts days of the watched days, never a percentage (r4 P2-11)', async () => {
    await render(heat)
    const [practice, fixes] = rows()
    expect(practice!.querySelector('[data-testid="mushi-signal-heat-sum"]')!.textContent).toBe('2 of 3 watched days')
    expect(practice!.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('/practice: signals on 2 of the last 30 days, watched on 1 day.')
    expect(cell(practice!, '5 Dec').dataset.state).toBe('high')
    expect(cell(practice!, '24 Nov').dataset.state).toBe('low')
    expect(fixes!.querySelector('[data-testid="mushi-signal-heat-sum"]')!.textContent).toBe('0 of 2 watched days')
    expect(container.querySelector('[data-testid="mushi-signal-heat"]')!.textContent).not.toMatch(/%/)
    expect(container.querySelector('[data-testid="mushi-signal-heat-more"]')!.textContent).toContain('3 more screens')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('draws only from the first watched day, says so once, and counts the quiet screens past the first six', async () => {
    await render({ ...heat, rows: [heat.rows[0]!, ...Array.from({ length: 9 }, (_, i) => ({ ...heat.rows[1]!, route: `/quiet-${i}` }))] })
    // The first signal was 20 days ago: the nine days before it are one line, not nine cells in every row.
    expect(cell(rows()[0]!, '24 Nov')).not.toBeNull()
    expect(rows()[0]!.querySelectorAll('[data-state]')).toHaveLength(21)
    expect(container.querySelector('[data-testid="mushi-signal-heat-from"]')!.textContent).toBe('Nothing was watched before 24 Nov')
    expect(rows()).toHaveLength(7)
    const more = container.querySelector<HTMLButtonElement>('[data-testid="mushi-signal-heat-quiet"]')!
    expect(more.textContent).toBe('3 more screens watched, no signal')
    await act(async () => more.click())
    expect(rows()).toHaveLength(10)
  })

  it('the legend shows all four states', async () => {
    await render(heat)
    const legend = container.querySelector('[aria-label="What the cells mean"]')!
    expect(Array.from(legend.querySelectorAll<HTMLElement>('[data-state]')).map((c) => c.dataset.state)).toEqual(['not_measured', 'zero', 'low', 'high'])
  })

  it('a strip that could not be read is not an empty one', async () => {
    await render(null)
    expect(container.querySelector('[data-testid="mushi-signal-heat-unread"]')).not.toBeNull()
    expect(rows()).toHaveLength(0)
    await render({ ...heat, rows: [], moreScreens: 0 })
    expect(container.querySelector('[data-testid="mushi-signal-heat-empty"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="mushi-signal-heat-unread"]')).toBeNull()
  })
})
