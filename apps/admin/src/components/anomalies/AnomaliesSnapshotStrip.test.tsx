/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/anomalies/AnomaliesSnapshotStrip.test.tsx
 * PURPOSE: How many jumps wait is said once: by the heading on the Summary tab, by the strip on the others.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: true }) }))

import { AnomaliesSnapshotStrip } from './AnomaliesSnapshotStrip'
import { EMPTY_ANOMALIES_STATS } from './AnomaliesStatsTypes'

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

const show = (openAnomalies: number, countBelow: boolean, answered: Partial<typeof EMPTY_ANOMALIES_STATS> = {}) => {
  const stats = { ...EMPTY_ANOMALIES_STATS, metricPointCount: 90, distinctMetrics: 12, openAnomalies, ...answered }
  act(() => root.render(createElement(MemoryRouter, null, createElement(AnomaliesSnapshotStrip, { stats, statsFetchedAt: null, countBelow, onReview: () => {} }))))
  return host.textContent ?? ''
}

it.each([0, 3])('leaves the count of %i to the heading below, and keeps the other numbers', (open) => {
  const text = show(open, true)
  expect(text).not.toContain('Spikes to review')
  expect(text).not.toContain('sudden jump')
  expect(text).toContain('Metrics watched')
  expect(text).toContain('After a release')
  // The way to the list stays while some wait.
  expect(text.includes('Confirm or dismiss')).toBe(open > 0)
})

it('says the count itself on a tab without that heading', () => {
  expect(show(3, false)).toContain('Spikes to review')
})

it.each([{ confirmedAnomalies: 1 }, { dismissedAnomalies: 2 }])('does not say there were no jumps once some were answered: %o', (answered) => {
  expect(show(0, false)).toContain('No sudden jumps across 12 metrics.')
  const text = show(0, false, answered)
  expect(text).toContain('No sudden jumps left to check across 12 metrics.')
  expect(text).not.toContain('No sudden jumps across')
})
