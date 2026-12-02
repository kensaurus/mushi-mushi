/**
 * FILE: apps/admin/src/components/cost/BudgetForecastCard.test.tsx
 * PURPOSE: Month-end forecast stays at or above spend already logged, and the
 *          UTC month length is the real one (November has 30 days).
 *
 * OVERVIEW:
 * - Renders BudgetForecastCard at a fixed UTC instant in November 2026
 * - Checks the "Month so far" day count and the linear forecast dollars
 *
 * DEPENDENCIES:
 * - vitest, react-dom/client, BudgetForecastCard
 *
 * USAGE:
 * - `pnpm --filter @mushi-mushi/admin exec vitest run src/components/cost/BudgetForecastCard.test.tsx`
 *
 * NOTES:
 * - spendMonthUsd is the "This month" figure on Team → AI spend. The 14-day
 *   series can omit earlier days of the month, so the forecast must take it.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BudgetForecastCard } from './BudgetForecastCard'
import type { DailySpendSeries } from './dailySpendSeries'
import { formatSpendUsd } from '../../lib/costView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../lib/useActiveOrgRole', () => ({
  useActiveOrgRole: () => ({ role: null, canManage: false }),
}))

/** 20 Nov 2026, 15:00 UTC. November has 30 days; 10 of them are still ahead. */
const NOW = new Date('2026-11-20T15:00:00.000Z')

function seriesWithRecentSpend(): DailySpendSeries {
  const days: string[] = []
  const values: number[] = []
  for (let offset = 13; offset >= 0; offset--) {
    const d = new Date(Date.UTC(2026, 10, 20 - offset))
    days.push(d.toISOString().slice(0, 10))
    values.push(offset === 13 ? 0.14 : 0)
  }
  return {
    days,
    values,
    totalUsd: 0.14,
    activeDays: 1,
    peakUsd: 0.14,
    peakDayLabel: 'Nov 7',
    todayUsd: 0,
    todayLabel: 'Nov 20',
  }
}

function cellValue(container: HTMLElement, label: string): string {
  const labelEl = Array.from(container.querySelectorAll('p')).find((p) => p.textContent === label)
  return labelEl?.nextElementSibling?.textContent ?? ''
}

describe('BudgetForecastCard month-end forecast', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  it('stays at or above spend already logged, and November has 30 days', async () => {
    await act(async () => {
      root.render(createElement(BudgetForecastCard, {
        projectId: null,
        series: seriesWithRecentSpend(),
        fmtSpend: formatSpendUsd,
        // $1.25 logged this month, mostly before the 14-day window.
        spendMonthUsd: 1.25,
      }))
    })

    // 14-day average is $0.01. Ten UTC days remain. 1.25 + 0.01 * 10 = 1.35.
    expect(cellValue(container, 'Month so far')).toBe('20 of 30 days')
    expect(cellValue(container, 'Linear forecast')).toBe('$1.35')
  })
})
