/**
 * @vitest-environment jsdom
 *
 * Timeline answers one question, "is the app better?", with one picture (ADR 0163): the sentence and
 * the line of releases come first, the numbers of the month after them, and the only filled button
 * opens the newest release.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimelineData, TimelinePoint } from '../lib/timeline'

const s = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ data: { projects: [] }, activeProject: { project_id: 'p1', project_name: 'Harbour Shop' } }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/usePageData', () => ({ usePageData: () => ({ data: s.data, loading: false, error: null, reload: () => {} }) }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ isOperator: false, canEditProject: true }) }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ children }: { children?: ReactNode }) => createElement('header', null, children) }))

import { TimelinePage } from './TimelinePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const stop = (id: string, at: string, over: Partial<TimelinePoint> = {}): TimelinePoint => ({
  id: `release:${id}`, kind: 'release', at, label: id, title: null, status: 'published', version: id, runs: [], cost_usd: null, judged: 0, cached: 0,
  score: null, improved_screens: 0, reports_closed: 0, reports: [], baselines: 0, ...over,
})
const data = (over: Partial<TimelineData>): TimelineData => ({
  rail: 'releases', points: [], surfaces: [], settings: { keep_releases: 24 },
  month: { since: '2026-11-25T00:00:00Z', releases: 2, reports_closed: 9, top_reports: [{ id: 'r1', title: 'The pay button can charge twice' }], screens_improved: 0, screens_up: 2, screens_down: 1, runs: 3, cost_usd: 2.1, judged: 1, cached: 3, movers: [] },
  ...over,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const show = async (d: TimelineData) => {
  s.data = d
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(TimelinePage))))
}
const filled = () => [...host.querySelectorAll('a, button')].filter((b) => /\bbg-brand\b/.test(b.className))

describe('TimelinePage', () => {
  it('answers first, draws second, counts last', async () => {
    await show(data({ points: [stop('1.0.0', '2026-11-21T00:00:00Z', { score: 6 }), stop('1.1.0', '2026-12-10T00:00:00Z', { score: 8, reports_closed: 1, reports: [{ id: 'r1', title: 'The pay button can charge twice' }] })] }))
    const text = host.textContent!
    const places = ['up from 6', 'Bugs with a fix in this release', 'Bugs with a fix this month', 'Screens improved, 30 days'].map((w) => text.indexOf(w))
    expect(places.every((p) => p >= 0)).toBe(true)
    expect([...places].sort((a, b) => a - b)).toEqual(places)
    expect(text).toContain('and 8 more')
  })

  it('has one filled button, and it opens the newest release', async () => {
    await show(data({ points: [stop('1.0.0', '2026-11-21T00:00:00Z'), stop('1.1.0', '2026-12-10T00:00:00Z')] }))
    expect(filled().map((b) => [b.textContent, b.getAttribute('href')])).toEqual([['Open the newest release', '/releases?release=1.1.0']])
    // An older stop opens its own release; the newest needs no second button for the same thing.
    expect(host.textContent).not.toContain('Open 1.1.0')
    await act(async () => (host.querySelector('[data-rail-index="0"] button') as HTMLButtonElement).click())
    expect([...host.querySelectorAll('a')].find((a) => a.textContent === 'Open 1.0.0')?.getAttribute('href')).toBe('/releases?release=1.0.0')
  })

  it('says "not checked" instead of a number when the fixes could not be read', async () => {
    await show(data({ rail: 'runs', points: [stop('x', '2026-12-10T00:00:00Z', { id: 'run:x', kind: 'run', reports_closed: null })], month: { ...data({}).month, reports_closed: null, top_reports: [] } }))
    expect(host.textContent!.match(/Not checked: the fixes could not be read/g)).toHaveLength(2)
    expect(filled()).toHaveLength(0)
  })
})
