/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/charts/ChartAnnotations.test.tsx
 * PURPOSE: A weekly chart's last point is a week that is still running. The overlay stopped at
 *          that week's start, so this week's deploys and key changes never drew (live Judge
 *          trend, 2026-12-05: 200 events, 0 marks).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ChartEvent } from '../../lib/apiSchemas'
import { ChartAnnotations } from './ChartAnnotations'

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

function event(occurred_at: string, kind: ChartEvent['kind'] = 'deploy'): ChartEvent {
  return { occurred_at, kind, label: `${kind} mark`, href: null, project_id: null }
}

const FROM = '2026-09-28T00:00:00.000Z'
const LAST_POINT = '2026-11-30T00:00:00.000Z'
const WEEK_END = '2026-12-07T00:00:00.000Z'
const events = [
  event('2026-10-01T10:00:00.000Z', 'byok'),
  event('2026-12-03T10:00:00.000Z'), // this week: after the last point's start
  event('2026-12-09T10:00:00.000Z'), // after the week ends
  event('2026-09-20T10:00:00.000Z'), // before the chart
]

function marks(): { kind: string | null; left: string }[] {
  return [...host.querySelectorAll<HTMLElement>('[data-kind]')].map((el) => ({
    kind: el.getAttribute('data-kind'),
    left: el.style.left,
  }))
}

describe('ChartAnnotations', () => {
  it("draws this week's events on the last point when the last week's end is given", () => {
    act(() => {
      root.render(
        createElement(ChartAnnotations, { events, fromIso: FROM, toIso: LAST_POINT, lastBucketEndIso: WEEK_END }),
      )
    })
    const drawn = marks()
    expect(drawn).toHaveLength(2)
    expect(drawn[1]).toEqual({ kind: 'deploy', left: '100%' })
    expect(Number.parseFloat(drawn[0].left)).toBeGreaterThan(0)
    expect(Number.parseFloat(drawn[0].left)).toBeLessThan(10)
  })

  it('keeps the strict window without it', () => {
    act(() => {
      root.render(createElement(ChartAnnotations, { events, fromIso: FROM, toIso: LAST_POINT }))
    })
    expect(marks().map((m) => m.kind)).toEqual(['byok'])
  })
})
