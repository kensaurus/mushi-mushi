/**
 * FILE: apps/admin/src/components/cost/BudgetForecastCard.test.tsx
 * PURPOSE: Month-end forecast stays at or above spend already logged, names
 *          the two daily rates, and the UTC month length is the real one
 *          (November has 30 days) even when the host clock is ahead of UTC.
 *
 * OVERVIEW:
 * - Renders BudgetForecastCard at a fixed UTC instant in November 2026
 * - Checks the linear forecast, the 7-day weighted forecast, and the help text
 * - Re-runs the day count in a process with TZ=Asia/Tokyo
 *
 * DEPENDENCIES:
 * - vitest, react-dom/client, node:child_process, BudgetForecastCard
 *
 * USAGE:
 * - `pnpm --filter @mushi-mushi/admin exec vitest run src/components/cost/BudgetForecastCard.test.tsx`
 *
 * NOTES:
 * - spendMonthUsd is the "This month" figure on Team → AI spend. The 14-day
 *   series can omit earlier days of the month, so the forecast must take it.
 * - On a UTC runner the old local-midnight month length also returns 30, so
 *   the day-count assertion runs in its own process ahead of UTC.
 */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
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

/** Set only in the child process whose TZ is Asia/Tokyo. */
const TZ_CHILD = process.env.BUDGET_FORECAST_TZ_CHILD === '1'

// path.resolve, not `new URL(relative, import.meta.url)`: Vite rewrites that
// pattern into an asset URL, which is not a file path.
const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '../../..')
const vitestEntry = resolve(adminRoot, 'node_modules/vitest/vitest.mjs')
const cardSource = resolve(here, 'BudgetForecastCard.tsx')

/** 20 Nov 2026, 15:00 UTC. November has 30 days; 10 of them are still ahead. */
const NOW = new Date('2026-11-20T15:00:00.000Z')

const FORECAST_BASIS = 'Starts with logged UTC month-to-date spend. The 14-day average and the 7-day weighted average are each applied to the full UTC days after today.'

function daysEndingOn20Nov(values: number[]): DailySpendSeries {
  const days: string[] = []
  for (let offset = values.length - 1; offset >= 0; offset--) {
    days.push(new Date(Date.UTC(2026, 10, 20 - offset)).toISOString().slice(0, 10))
  }
  const totalUsd = values.reduce((sum, value) => sum + value, 0)
  const peakUsd = Math.max(...values)
  return {
    days,
    values,
    totalUsd,
    activeDays: values.filter((value) => value > 0).length,
    peakUsd,
    peakDayLabel: 'Nov 20',
    todayUsd: values[values.length - 1] ?? 0,
    todayLabel: 'Nov 20',
  }
}

/** $0.14 on the oldest day only. The 14-day average is $0.01; the last 7 days are $0. */
function seriesWithRecentSpend(): DailySpendSeries {
  const values = Array.from({ length: 14 }, (_, index) => (index === 0 ? 0.14 : 0))
  return { ...daysEndingOn20Nov(values), peakDayLabel: 'Nov 7' }
}

/**
 * Last 7 days: six at $0.04 and the newest at $0.20.
 * EMA α = 0.25 finishes at $0.08, so ten days left add $0.80.
 */
function seriesWithWeightedRecentSpend(): DailySpendSeries {
  const values = [0, 0, 0, 0, 0, 0, 0, 0.04, 0.04, 0.04, 0.04, 0.04, 0.04, 0.20]
  return daysEndingOn20Nov(values)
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

  it('stays at or above spend already logged, and names both daily rates', async () => {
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
    expect(cellValue(container, 'At the 14-day average')).toBe('$1.35')
    expect(container.textContent).toContain(FORECAST_BASIS)
  })

  it('applies the 7-day weighted average to the UTC days still left', async () => {
    await act(async () => {
      root.render(createElement(BudgetForecastCard, {
        projectId: null,
        series: seriesWithWeightedRecentSpend(),
        fmtSpend: formatSpendUsd,
        spendMonthUsd: 1.25,
      }))
    })

    // 1.25 + 0.08 * 10 = 2.05. The old formula was the average times every day of the month.
    expect(cellValue(container, "At the last week's pace")).toBe('$2.05')
  })

  it('requires the logged month total instead of defaulting a missing one to zero', () => {
    const src = readFileSync(cardSource, 'utf8')
    expect(src).toMatch(/spendMonthUsd:\s*number/)
    expect(src).not.toMatch(/spendMonthUsd\?:/)
    expect(src).not.toMatch(/spendMonthUsd\s*=\s*0/)
  })

  if (TZ_CHILD) {
    it('shows 30 UTC days in November when the host timezone is ahead of UTC', async () => {
      const probe = new Date('2026-11-20T15:00:00.000Z')
      // Asia/Tokyo is UTC+9, so 15:00Z is already the 21st locally. A UTC
      // process still says the 20th, and the old local-midnight month length
      // then also says November has 30 days.
      expect(probe.getTimezoneOffset()).toBeLessThan(0)
      expect(probe.getDate()).toBe(21)

      await act(async () => {
        root.render(createElement(BudgetForecastCard, {
          projectId: null,
          series: seriesWithRecentSpend(),
          fmtSpend: formatSpendUsd,
          spendMonthUsd: 1.25,
        }))
      })

      expect(cellValue(container, 'Month so far')).toBe('20 of 30 days')
    })
  } else {
    it('runs the November day count in a process ahead of UTC', () => {
      const env: NodeJS.ProcessEnv = { ...process.env, TZ: 'Asia/Tokyo', BUDGET_FORECAST_TZ_CHILD: '1' }
      for (const key of Object.keys(env)) {
        if (key.startsWith('VITEST')) delete env[key]
      }
      const result = spawnSync(process.execPath, [
        vitestEntry,
        'run',
        'src/components/cost/BudgetForecastCard.test.tsx',
        '-t',
        '30 UTC days in November',
      ], {
        cwd: adminRoot,
        env,
        encoding: 'utf8',
        timeout: 55_000,
      })
      const output = `${result.stdout}\n${result.stderr}`
      // A filter that matches nothing still exits 0, with every test skipped.
      expect(result.status, output).toBe(0)
      expect(output).toContain('1 passed')
    }, 60_000)
  }
})

type BudgetForecastProps = Parameters<typeof BudgetForecastCard>[0]

// A missing month-to-date total must not type-check. The card used to default
// it to zero and could then forecast below spend already logged.
// @ts-expect-error spendMonthUsd is required
const _forecastWithoutMonthSpend: BudgetForecastProps = { projectId: null, series: seriesWithRecentSpend(), fmtSpend: formatSpendUsd }
void _forecastWithoutMonthSpend
