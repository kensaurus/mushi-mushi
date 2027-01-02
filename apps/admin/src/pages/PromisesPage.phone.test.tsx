/**
 * @vitest-environment jsdom
 */

/**
 * The Promises table on a phone (owner's console audit, 2026-12-16): it had an 896px minimum width,
 * so a phone scrolled sideways through it. Under 640px each row now stacks and each cell names its
 * column; from 640px up it is the table it was.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { leadNumber, promiseTile } from '../lib/promiseTiles'
import { consoleDate } from '../lib/format'
import { PromisesTable } from './PromisesPage'
import type { PromiseHealthData } from '../lib/promiseHealth'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.parse('2026-12-16T12:00:00Z')
const data: PromiseHealthData = {
  projectId: 'p1',
  generatedAt: new Date(NOW).toISOString(),
  freshDays: 7,
  promises: [
    {
      promise: 'N7',
      state: 'ok',
      measured: 1,
      total: 1,
      metrics: [{ id: 'diagnosis_agreement', computed: true, unit: 'share', value: 0.8, of: 15, windowDays: 14, lastAt: new Date(NOW - 86_400_000).toISOString(), producedLately: true, state: 'ok', population: 'everyone' }],
    },
  ],
}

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

describe('Promises table on a phone', () => {
  it('has no minimum width under 640px, and stacks each row with its cells named', () => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data, now: NOW }))))
    const table = container.querySelector('[data-testid="promises-table"]')!
    const classes = table.className.split(/\s+/)
    // The minimum is for 640px and up only, and fits a 1024px window beside the sidebar.
    expect(classes.filter((c) => /^(@container|min-w-)/.test(c))).toEqual([])
    expect(classes).toContain('sm:min-w-2xl')
    expect(classes).toContain('max-sm:block')
    expect(container.querySelector('thead')!.className).toContain('max-sm:sr-only')
    // The box that scrolls holds the hidden words too: without a position of its own they widened the page.
    expect(table.parentElement!.className.split(/\s+/)).toEqual(expect.arrayContaining(['relative', 'overflow-x-auto']))
    const row = container.querySelector('[data-testid="promises-row"]')!
    expect(row.className).toContain('max-sm:block')
    const labels = Array.from(row.querySelectorAll('td[data-label]')).map((td) => td.getAttribute('data-label'))
    expect(labels).toEqual(expect.arrayContaining(['Target: ', 'Counted over: ', 'Newest data: ', 'State: ']))
  })

  it('keeps "Everyone" on a phone when it says why there is no number, and only then', () => {
    const row = data.promises[0]!
    type Row = PromiseHealthData['promises'][number]
    const own: Row = { ...row, metrics: [{ ...row.metrics[0]!, audience: 'users', population: 'your_users' }] }
    const cell = (everyone?: Row[]) => {
      act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data: { ...data, promises: [own], everyone }, now: NOW }))))
      return container.querySelector('[data-testid="promises-everyone"]')!
    }
    const without = cell([{ ...own, metrics: [{ ...own.metrics[0]!, value: null, of: 0, state: 'not_checked', notMeasuredReason: 'empty_window' }] }])
    expect(without.textContent).toMatch(/^Not measured: [a-z].{8,}/)
    expect(without.className).not.toContain('max-sm:hidden')
    // What it does not count is said there too.
    expect(cell().textContent).toBe('Counts your users only')
    expect(cell().className).not.toContain('max-sm:hidden')
    expect(cell([own]).className).not.toContain('max-sm:hidden')
  })

  it("says Can't tell yet for 12 of 15 against 80%, with the range in words", () => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data, now: NOW }))))
    const row = container.querySelector('[data-testid="promises-row"]')!
    expect(row.getAttribute('data-number-state')).toBe('cant_tell')
    expect(row.textContent).toContain("Can't tell yet")
    expect(row.textContent).toContain('could be 55% to 93% (target at least 80%)')
  })

  it('shows only the number that decides a promise, and says when one behind the toggle needs you (2026-12-18)', () => {
    const base = data.promises[0]!.metrics[0]!
    const two: PromiseHealthData = {
      ...data,
      promises: [{ ...data.promises[0]!, total: 2, metrics: [base, { ...base, id: 'breakdown_agreement', value: 0.36, of: 200 }] }],
    }
    act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data: two, now: NOW }))))
    const rows = () => Array.from(container.querySelectorAll('[data-testid="promises-row"]'))
    expect(rows()).toHaveLength(1)
    // The same number Home leads with.
    const tile = promiseTile(two.promises[0]!, NOW)
    expect(rows()[0]!.getAttribute('data-metric')).toBe(leadNumber(tile)!.id)
    const more = container.querySelector('[data-testid="promises-show-more"]') as HTMLButtonElement
    expect(more.textContent).toMatch(/^1 more number/)
    act(() => more.click())
    expect(rows()).toHaveLength(2)
    const hidden = rows()[1]!.getAttribute('data-number-state') === 'needs_you'
    expect(container.querySelector('[data-testid="promises-also-need-you"]') != null).toBe(hidden)
  })
})

describe('Everyone on a phone', () => {
  const cell = (everyone: object, users: object = {}) => {
    const base = data.promises[0]!.metrics[0]!
    const mine = { ...base, audience: 'your_users', population: 'your_users', ...users }
    const both = { ...data, promises: [{ ...data.promises[0]!, metrics: [mine] }], everyone: [{ ...data.promises[0]!, metrics: [{ ...mine, population: 'everyone', ...everyone }] }] } as unknown as PromiseHealthData
    act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data: both, now: NOW }))))
    return container.querySelector('[data-testid="promises-everyone"]')!
  }
  const none = { value: null, of: null, state: 'no_data', reason: 'No answers from your team yet' }

  it('keeps the line and its reason when only Everyone has no value', () => {
    const td = cell(none)
    expect(td.textContent).toContain('Not measured: ')
    expect(td.className).not.toContain('max-sm:hidden')
  })

  it('has no line when neither number has a value: the state above says why', () => {
    expect(cell(none, none).className).toContain('max-sm:hidden')
  })
})

// Console review 2026-12-18 G1: each number's last 30 days, and every day as a table.
describe('Promises trend', () => {
  it('draws the kept days ending on today, and opens every day as a list', () => {
    const kept = [3, 2, 1].map((d, i) => ({ day: new Date(NOW - d * 86_400_000).toISOString().slice(0, 10), value: 0.7 + i * 0.03 }))
    act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data: { ...data, trends: { diagnosis_agreement: kept } }, now: NOW }))))
    const trend = container.querySelector('[data-testid="promises-trend"]')!
    expect(trend.querySelector('[data-testid="promise-trend"]')!.getAttribute('aria-label')).toBe('From 70% to 80% over 4 days')
    const days = Array.from(trend.querySelectorAll('[data-testid="promises-trend-days"] li')).map((r) => r.textContent)
    expect(days).toEqual([['2026-12-13', '70%'], ['2026-12-14', '73%'], ['2026-12-15', '76%'], ['2026-12-16', '80%']].map(([d, v]) => consoleDate(d, { timeZone: 'UTC' }) + v))
  })

  it('draws no trend when the kept days could not be read', () => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data: { ...data, trends: null }, now: NOW }))))
    expect(container.querySelector('[data-testid="promises-trend"]')).toBeNull()
  })

  it('draws no trend before any day is kept', () => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data: { ...data, trends: {} }, now: NOW }))))
    expect(container.querySelector('[data-testid="promises-trend"]')).toBeNull()
  })
})
