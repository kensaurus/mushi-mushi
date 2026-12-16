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
    // The 896px minimum is for 640px and up only.
    expect(classes).not.toContain('min-w-4xl')
    expect(classes).toContain('sm:min-w-4xl')
    expect(classes).toContain('max-sm:block')
    expect(container.querySelector('thead')!.className).toContain('max-sm:sr-only')
    const row = container.querySelector('[data-testid="promises-row"]')!
    expect(row.className).toContain('max-sm:block')
    const labels = Array.from(row.querySelectorAll('td[data-label]')).map((td) => td.getAttribute('data-label'))
    expect(labels).toEqual(expect.arrayContaining(['Target: ', 'Window: ', 'Newest data: ', 'State: ']))
  })

  it("says Can't tell yet for 12 of 15 against 80%, with the range in words", () => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PromisesTable, { data, now: NOW }))))
    const row = container.querySelector('[data-testid="promises-row"]')!
    expect(row.getAttribute('data-number-state')).toBe('cant_tell')
    expect(row.textContent).toContain("Can't tell yet")
    expect(row.textContent).toContain('could be 55% to 93% (target at least 80%)')
  })
})
