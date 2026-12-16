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
    expect(words('N4')).toContain('Meets target')
    expect(words('N5')).toContain('Planned')
  })

  it('shows at most two numbers, each with whose, n, window and how new (G3)', async () => {
    await render(data)
    for (const t of tiles()) expect(t.querySelectorAll('[data-testid="promise-tile-number"]').length).toBeLessThanOrEqual(2)
    const n6 = tile('N6').querySelectorAll('[data-testid="promise-tile-number"]')
    expect(n6[0]!.textContent).toContain('0%')
    expect(n6[0]!.textContent).toMatch(/All activity in this app · based on 20 · last 30 days · newest data/)
    // The stale grade says how old its data is, never the page's load time (M2).
    expect(tile('N7').textContent).toMatch(/newest data \d+ Dec/)
  })

  it('a planned number shows as Planned, never as a value or a zero (T8)', async () => {
    await render(data)
    const n1 = Array.from(tile('N1').querySelectorAll<HTMLElement>('[data-testid="promise-tile-number"]'))
    const journey = n1.find((n) => n.dataset.metric === 'journey_completion')!
    expect(journey.textContent).toContain('Planned')
    expect(journey.textContent).not.toMatch(/\d/)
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

// North Star spec 2026-12-14, §1.5, §3.1: Code size's counts show on N4 as Predicted, in purple,
// apart from the numbers, and the tile keeps the state its measured numbers give it.
describe('PromiseTilesView, predicted numbers', () => {
  const predicted: PromiseHealthData['predicted'] = [
    { promise: 'N4', key: 'emptyCatch', value: 387, lastComputedAt: '2026-12-12T08:23:48.807Z', state: 'predicted', source: 'predicted' },
    { promise: 'N4', key: 'todo', value: 56, lastComputedAt: '2026-12-12T08:23:48.807Z', state: 'predicted', source: 'predicted' },
  ]

  it('shows them on N4 apart from its numbers, and every tile keeps its state', async () => {
    await render(data)
    const before = tiles().map((t) => t.dataset.state)
    await render({ ...data, predicted })
    expect(tiles().map((t) => t.dataset.state)).toEqual(before)
    const block = tile('N4').querySelector('[data-testid="promise-tile-predicted"]')!
    expect(block.textContent).toContain("Predicted from CI's code count, not measured")
    expect(Array.from(block.querySelectorAll<HTMLElement>('[data-testid="promise-tile-predicted-number"]')).map((n) => n.dataset.key)).toEqual(['emptyCatch', 'todo'])
    expect(block.textContent).toContain('Errors caught and dropped387')
    // Never among the tile's measured numbers (at most two).
    expect(tile('N4').querySelectorAll('[data-testid="promise-tile-number"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-testid="promise-tile-predicted"]')).toHaveLength(1)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('draws nothing predicted when CI never counted the app', async () => {
    await render({ ...data, predicted: [] })
    expect(container.querySelector('[data-testid="promise-tile-predicted"]')).toBeNull()
  })
})
