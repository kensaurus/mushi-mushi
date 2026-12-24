/**
 * @vitest-environment jsdom
 */

/**
 * Home's seven promise tiles (owner's North Star UI spec, 2026-12-14, §3.1, §3.6 item 3): each
 * tile in one of the six states, at most two numbers, each number saying whose, n, window and
 * how new its data is (G3); a Not measured tile says why (T6); a planned number is never shown as
 * a value (T8). The rendered section must read (comprehension guard).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PromiseTilesView } from './PromiseTiles'
import { comprehensionProblems } from '../../lib/comprehension'
import type { PromiseHealthData, PromiseHealthMetric, PromiseHealthRow } from '../../lib/promiseHealth'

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

const m = (over: Partial<PromiseHealthMetric>): PromiseHealthMetric => ({
  id: 'intent_share',
  computed: true,
  planned: false,
  unit: 'share',
  value: 0.9,
  of: 40,
  windowDays: 7,
  lastAt: daysAgo(1),
  producedLately: true,
  state: 'ok',
  ...over,
})
const planned = (id: string) => m({ id, computed: false, planned: true, value: null, of: null, windowDays: null, lastAt: null, producedLately: false, state: 'not_checked' })
const row = (promise: PromiseHealthRow['promise'], metrics: PromiseHealthMetric[]): PromiseHealthRow => ({ promise, state: 'ok', measured: 0, total: metrics.length, metrics })

const data: PromiseHealthData = {
  projectId: 'p1',
  generatedAt: daysAgo(0),
  freshDays: 7,
  audience: 'users',
  promises: [
    row('N1', [m({ value: null, of: 0, audience: 'users', reports: 0, lastAt: null, producedLately: false, state: 'not_checked' }), planned('journey_completion')]),
    row('N2', [m({ id: 'rage_clicks_per_1000_sessions', unit: 'rate', value: 0, of: 136, state: 'ok' })]),
    row('N3', [m({ id: 'closed_untold', unit: 'count', value: 3, of: 4, windowDays: 30, state: 'needs_you' })]),
    row('N4', [m({ id: 'told_fixed_before_live', unit: 'count', value: 0, of: 38, windowDays: 30, state: 'ok' })]),
    row('N5', [planned('task_time')]),
    row('N6', [m({ id: 'decisions_by_person', unit: 'share', value: 0, of: 20, windowDays: 30, state: 'ok' }), m({ id: 'held_shipped_without_person', unit: 'count', value: 61, of: 75, windowDays: 30, state: 'needs_you' })]),
    row('N7', [m({ id: 'diagnosis_agreement', value: 0.79, of: 14, windowDays: 14, lastAt: daysAgo(7.5), producedLately: false, state: 'needs_you' })]),
  ],
}

async function render(d: PromiseHealthData | null, failed = false) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(PromiseTilesView, { data: d, failed, now: NOW })))
  })
}
const tiles = () => Array.from(container.querySelectorAll<HTMLElement>('[data-testid="promise-tile"]'))
const tile = (p: string) => container.querySelector<HTMLElement>(`[data-testid="promise-tile"][data-promise="${p}"]`)!

describe('PromiseTilesView', () => {
  it('draws the seven promises, each in its state', async () => {
    await render(data)
    expect(tiles().map((t) => [t.dataset.promise, t.dataset.state])).toEqual([
      ['N1', 'not_measured'],
      ['N2', 'no_target'],
      ['N3', 'needs_you'],
      ['N4', 'meets'],
      ['N5', 'planned'],
      ['N6', 'needs_you'],
      ['N7', 'needs_you'],
    ])
    const words = (p: string) => tile(p).querySelector('[data-testid="promise-tile-state"]')!.textContent
    expect(words('N1')).toContain('Not measured: no reports from your users in 7 days')
    expect(words('N2')).toContain('Measured, no target')
    expect(words('N4')).toBe('Meets target')
    expect(words('N5')).toContain('Planned')
  })

  it('shows the number that decides each state, with whose, n, window and how new (G3)', async () => {
    await render(data)
    for (const t of tiles()) expect(t.querySelectorAll('[data-testid="promise-tile-number"]').length).toBeLessThanOrEqual(1)
    // N6 needs you for the 61 unread ones, not for the 0% beside it: the row shows what decides it.
    const n6 = tile('N6').querySelector<HTMLElement>('[data-testid="promise-tile-number"]')!
    expect(n6.dataset.metric).toBe('held_shipped_without_person')
    expect(n6.textContent).toMatch(/All activity in this app · based on 75 · last \d+ days · newest data/)
    expect(tile('N6').textContent).toContain('61')
    // The stale grade says how old its data is, never the page's load time (M2).
    expect(tile('N7').textContent).toMatch(/newest data \d+ Dec/)
  })

  it('a planned number shows as Planned, never as a value or a zero (T8)', async () => {
    await render(data)
    expect(tile('N5').textContent).toContain('Planned')
    expect(tile('N5').querySelectorAll('td')[1]!.textContent).toBe('—')
    expect(tile('N1').textContent).not.toContain('Planned')
  })

  it('links the Promises table and passes the comprehension check', async () => {
    await render(data)
    expect(container.querySelector('a[href="/promises"]')).not.toBeNull()
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('says so when the numbers could not be read', async () => {
    await render(null, true)
    expect(tiles()).toHaveLength(0)
    expect(container.textContent).toContain('Could not read the promise numbers just now.')
  })
})

// North Star spec §1.5, §3.1: what the code predicts never changes a measured state. Its counts are on
// Promises; Home says only that they predict trouble for a promise that reads well.
describe('PromiseTilesView, predicted numbers', () => {
  const predicted: PromiseHealthData['predicted'] = [
    { promise: 'N4', key: 'emptyCatch', value: 387, lastComputedAt: '2026-12-12T08:23:48.807Z', state: 'predicted', source: 'predicted' },
  ]

  it('keeps every state, and says on N4 that the code predicts trouble', async () => {
    await render(data)
    const before = tiles().map((t) => t.dataset.state)
    expect(container.querySelector('[data-testid="promise-tile-trouble"]')).toBeNull()
    await render({ ...data, predicted })
    expect(tiles().map((t) => t.dataset.state)).toEqual(before)
    expect(tile('N4').querySelector('[data-testid="promise-tile-trouble"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid="promise-tile-trouble"]')).toHaveLength(1)
    expect(comprehensionProblems(container)).toEqual([])
  })
})

describe('PromiseTilesView, bars', () => {
  it('draws a bar only against an agreed target, with the target on it', async () => {
    await render(data)
    const bar = (p: string) => tile(p).querySelector('[role="img"]')?.getAttribute('aria-label')
    expect(bar('N3')).toBe('3 of 4, target 0 reports')
    expect(bar('N7')).toBe('79%, target at least 80%')
    // Measured with no target: words, never a bar that invents one.
    expect(bar('N2')).toBeUndefined()
    expect(tile('N2').textContent).toContain('no target set')
  })
})

// Console review 2026-12-18: G1 every promise showed only its current value; U6 five lines of notes under the table.
describe('PromiseTilesView trend and notes', () => {
  const days = (n: number, value = (i: number) => 0.6 + i * 0.01) => Array.from({ length: n }, (_, i) => ({ day: daysAgo(n - i).slice(0, 10), value: value(i) }))
  const trendCell = (p: string) => tile(p).querySelector<HTMLElement>('[data-testid="promise-tile-trend"]')!

  it('draws the kept days ending on the live value, as a line from seven days and as points before', async () => {
    await render({ ...data, trends: { closed_untold: days(12, () => 5), diagnosis_agreement: days(3) } })
    const line = trendCell('N3').querySelector('[data-testid="promise-trend"]')!
    expect(line.getAttribute('data-shape')).toBe('line')
    expect(line.getAttribute('data-points')).toBe('13')
    expect(line.getAttribute('aria-label')).toBe('From 5 to 3 over 13 days')
    expect(trendCell('N7').querySelector('[data-testid="promise-trend"]')!.getAttribute('data-shape')).toBe('points')
    // N4 has no kept day yet: only today, said in words.
    expect(trendCell('N4').querySelector('[data-testid="promise-trend-empty"]')!.textContent).toContain('from today')
  })

  it('draws the target line for a number held to one', async () => {
    await render({ ...data, trends: { diagnosis_agreement: days(10) } })
    expect(trendCell('N7').querySelector('[data-testid="promise-trend-bar"]')).not.toBeNull()
  })

  it('draws nothing when the kept days could not be read: never a flat line', async () => {
    await render({ ...data, trends: null })
    expect(container.querySelector('[data-testid="promise-trend"]')).toBeNull()
    expect(container.querySelector('[data-testid="promise-trend-empty"]')).toBeNull()
  })

  it('keeps the notes in the (i) beside the title, not as lines under the table', async () => {
    await render({ ...data, relabel: null, baseline: null })
    expect(container.querySelector('[data-testid="promises-relabel-note"]')).toBeNull()
    expect(container.querySelector('[data-testid="north-star-line"]')).toBeNull()
  })

  // Live walk 2026-12-19: before the first snapshot every row said "from today".
  it('hides the 30-day column until any number has a kept day', async () => {
    await render({ ...data, trends: {} })
    expect(container.querySelector('[data-testid="promise-tile-trend"]')).toBeNull()
    // After the first snapshot only today is kept, and today is drawn from the live value: still nothing.
    await render({ ...data, trends: { closed_untold: [{ day: new Date(NOW).toISOString().slice(0, 10), value: 3 }] } })
    expect(container.querySelector('[data-testid="promise-tile-trend"]')).toBeNull()
    expect([...container.querySelectorAll('th')].some((th) => th.textContent === '30 days')).toBe(false)
  })
})
