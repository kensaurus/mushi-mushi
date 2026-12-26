/**
 * @vitest-environment jsdom
 *
 * AI spend says which task cost the most and draws it inside each day's bar. A call without a price is
 * said in words and never becomes $0.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DailySpendChart, UnpricedLine } from './DailySpendChart'
import { SpendList, TaskName } from './SpendList'
import { spendByTask } from './spendByTask'
import type { SummaryRow } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.parse('2026-12-20T12:00:00Z')
const row = (day: string, operation: string, usd: number, calls = 1, unpriced = 0): SummaryRow => ({ day, operation, model: 'model-a', total_cost_usd: usd, calls, unpriced_calls: unpriced })
const ROWS = [
  row('2026-12-20', 'classify-report:stage2', 0.5, 2),
  row('2026-12-19', 'classify-report:stage2', 0.25),
  row('2026-12-19', 'fast-filter:stage1', 0.05),
  row('2026-12-18', 'judge-batch', 0, 3, 3),
  row('2026-11-01', 'fix-worker', 9),
]

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})
const show = (el: React.ReactElement) => act(() => root.render(<MemoryRouter>{el}</MemoryRouter>))
const at = (id: string) => host.querySelector(`[data-testid="${id}"]`)

describe('spendByTask', () => {
  it('takes the most expensive task of the last 14 days, not of all time', () => {
    const s = spendByTask(ROWS, NOW)
    expect(s.top?.operation).toBe('classify-report:stage2')
    expect(s.totalUsd).toBeCloseTo(0.8)
    expect(s.values).toHaveLength(14)
    expect(s.tasks).toBe(2)
    expect(s.unpricedCalls).toBe(3)
  })
})

describe('DailySpendChart', () => {
  it('names the task, opens its calls, and says what no bar holds', () => {
    const open = vi.fn()
    show(<DailySpendChart spend={spendByTask(ROWS, NOW)} onOpenTask={open} onOpenUnpriced={() => {}} />)
    expect(at('top-task')?.textContent).toBe('Classify report cost the most: $0.75 of $0.80.')
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('See its calls'))!.click())
    expect(open).toHaveBeenCalledWith('classify-report:stage2')
    expect(at('spend-unpriced')?.textContent).toContain('3 calls have no known price, so no bar holds them.')
    // The task's part and the rest add up to the day, in money.
    expect(host.querySelector('[data-day="12"]')?.getAttribute('title')).toMatch(/: \$0\.30 \(\$0\.25 Classify report, \$0\.0500 the other task\)$/)
    expect(host.querySelector('[data-testid="day-columns-key"]')?.textContent).not.toMatch(/this week/)
  })

  it('with one task there is no "rest"', () => {
    show(<DailySpendChart spend={spendByTask(ROWS.slice(0, 1), NOW)} onOpenTask={() => {}} onOpenUnpriced={() => {}} />)
    expect(at('top-task')?.textContent).toBe('Classify report cost $0.50, and nothing else cost anything.')
    expect(host.querySelectorAll('[data-testid="day-columns-key"] li')).toHaveLength(1)
  })

  it('with only unpriced calls says so, and shows no amount', () => {
    show(<UnpricedLine calls={1} onOpen={() => {}} alone />)
    expect(host.textContent).toContain('1 AI call has no known price, so there is nothing to draw.')
    expect(host.textContent).not.toContain('$')
  })
})

describe('SpendList', () => {
  const unread = { loading: false, failed: false, onRetry: () => {} }
  it('names tasks in words, the most expensive first', () => {
    show(<SpendList what="what each task cost" totals={{ 'fast-filter:stage1': 0.05, 'classify-report:stage2': 0.75 }} unread={unread} empty="None." name={(op) => <TaskName operation={op} />} />)
    expect([...host.querySelectorAll('li a')].map((a) => a.textContent)).toEqual(['Classify report', 'Fast filter'])
  })
  it('a list that could not be read is not an empty one', () => {
    show(<SpendList what="what each task cost" totals={{}} unread={{ ...unread, failed: true }} empty="None." name={(k) => k} />)
    expect(host.textContent).toContain('Could not read what each task cost.')
    expect(host.textContent).not.toContain('None.')
  })
})
