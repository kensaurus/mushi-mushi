/**
 * @vitest-environment jsdom
 */

/**
 * Screens' coverage map (ADR 0137): one line of how much of the app an
 * explore run reached, as which persona; the routes behind a closed
 * disclosure, filterable by why each was or was not seen; public pages never
 * counted as the app; one of the four status words only; nothing while the
 * release flag is off. The rendered map must read (comprehension guard).
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { coverageFilters, coverageRows, coverageScope, coverageState, ScreensCoverageView, type CoverageData, type CoverageRow } from './ScreensCoverage'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

async function render(el: ReactElement) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, el))
  })
}
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`)

const row = (route_key: string, status: CoverageRow['status'], over: Partial<CoverageRow> = {}): CoverageRow => ({
  route_key,
  sources: ['code', 'explored'],
  status,
  reason: null,
  final_path: null,
  reached_via: [],
  surface_key: null,
  ...over,
})
const zero = { reached: 0, redirected: 0, needs_sign_in: 0, needs_role: 0, needs_example: 0, not_found: 0, error: 0, orphan: 0, not_in_code: 0, not_tried: 0 }

const data = (over: Partial<CoverageData> = {}): CoverageData => ({
  available: true,
  run: { runId: '20261209-101500-ab12', persona: 'Alice (owner)', at: '2026-12-09T10:15:00Z', signedIn: true },
  summary: { appRoutes: 4, reached: 2, publicPages: 1, counts: { ...zero, reached: 2, needs_role: 1, not_tried: 1 }, line: '2 of 4 app routes reached · 1 needs a role · 1 not tried · 1 public page' },
  rows: [
    row('/settings', 'reached', { reached_via: [{ label: 'Settings › Billing tab › Change plan dialog', kind: 'dialog', steps: ['Billing', 'Change plan'], surfaceKey: null }] }),
    row('/', 'reached'),
    row('/admin', 'needs_role', { reason: 'This account may not see it: it needs another role or plan.' }),
    row('/words', 'not_tried', { reason: 'The time budget ran out first.' }),
    row('/blog/hello', 'not_in_code', { sources: ['sitemap', 'explored'], reason: 'A public page: the sitemap lists it, the code has no route for it.' }),
  ],
  ...over,
})

describe('ScreensCoverageView', () => {
  it('shows nothing while explore is off for the app, or before its first run', async () => {
    await render(createElement(ScreensCoverageView, { data: data({ available: false }) }))
    expect(byTestId('screens-coverage-map')).toBeNull()
    await render(createElement(ScreensCoverageView, { data: data({ run: null, summary: null, rows: [] }) }))
    expect(byTestId('screens-coverage-map')).toBeNull()
  })

  it('says how much of the app it reached as the persona, with one status word, and reads cleanly', async () => {
    await render(createElement(ScreensCoverageView, { data: data() }))
    const line = byTestId('screens-coverage-line')!
    // Review r8 #24: the line names the check that drew the map (the time is the viewer's zone).
    expect(line.textContent).toMatch(/Route map from the signed-in check of 9 Dec \d\d:\d\d as Alice \(owner\):/)
    expect(line.textContent).toContain('2 of 4 app routes reached · 1 needs a role · 1 not tried · 1 public page')
    // The persona is named once.
    expect(line.textContent!.split('Alice (owner)').length - 1).toBe(1)
    expect(line.querySelector('[data-status-word="needs_you"]')).not.toBeNull()
    // The routes start closed (disclosures start closed), and list the click path that reached each state.
    expect((byTestId('screens-coverage-details') as HTMLDetailsElement).open).toBe(false)
    expect(container.textContent).toContain('Settings › Billing tab › Change plan dialog')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('filters the routes by why each was or was not seen, needing a person first', async () => {
    await render(createElement(ScreensCoverageView, { data: data() }))
    const listed = () => Array.from(container.querySelectorAll('[data-testid="screens-coverage-rows"] li')).map((li) => li.getAttribute('data-status'))
    expect(listed()).toEqual(['needs_role', 'not_tried', 'reached', 'reached', 'not_in_code'])
    const chip = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Needs a role'))!
    await act(async () => chip.click())
    expect(listed()).toEqual(['needs_role'])
  })
})

describe('the pure parts', () => {
  it('says signed out when the run had no test account, and names the persona once', () => {
    expect(coverageScope({ persona: 'Alice', signedIn: true })).toBe('Your app as Alice')
    expect(coverageScope({ persona: 'Alice', signedIn: false })).toBe('Your app as Alice, signed out')
    expect(coverageScope({ persona: null, signedIn: true })).toBe('Your app, signed in')
    expect(coverageScope({ persona: null, signedIn: false })).toBe('Your app, signed out')
  })

  it('review r8 #24: names the check the map came from, so it never reads as "This check"', () => {
    // The walk: a signed-out check at 22:15 JST drew "1 of 75 app routes reached" above the 15:47 signed-in check's "72 of 72 screens".
    expect(coverageScope({ persona: null, signedIn: false, at: '2026-12-10T13:15:18Z' }, { timeZone: 'Asia/Tokyo' })).toBe('Route map from the signed-out check of 10 Dec 22:15')
    expect(coverageScope({ persona: 'Alice', signedIn: true, at: '2026-12-10T06:47:36Z' }, { timeZone: 'Asia/Tokyo' })).toBe('Route map from the signed-in check of 10 Dec 15:47 as Alice')
  })

  it('review r8 follow-up: a run that did not record its sign-in is never called signed out', () => {
    expect(coverageScope({ persona: null, signedIn: null, at: '2026-12-10T13:15:18Z' }, { timeZone: 'Asia/Tokyo' })).toBe('Route map from the check of 10 Dec 22:15, sign-in not recorded')
    expect(coverageScope({ persona: 'Alice', signedIn: null })).toBe('Your app as Alice, sign-in not recorded')
    expect(coverageScope({ persona: null, signedIn: null })).toBe('Your app, sign-in not recorded')
  })

  it('OK only when every app route was reached; Not checked when only the budget left some', () => {
    expect(coverageState({ appRoutes: 3, reached: 3, publicPages: 0, counts: { ...zero, reached: 3 }, line: '' })).toBe('ok')
    expect(coverageState({ appRoutes: 3, reached: 2, publicPages: 0, counts: { ...zero, reached: 2, not_tried: 1 }, line: '' })).toBe('not_checked')
    expect(coverageState({ appRoutes: 3, reached: 2, publicPages: 0, counts: { ...zero, reached: 2, not_found: 1 }, line: '' })).toBe('needs_you')
    expect(coverageState({ appRoutes: 0, reached: 0, publicPages: 4, counts: zero, line: '' })).toBe('not_checked')
  })

  it('offers only the filters that occur, in their order', () => {
    expect(coverageFilters(data().rows)).toEqual([
      { status: 'needs_role', n: 1 },
      { status: 'not_tried', n: 1 },
      { status: 'reached', n: 2 },
      { status: 'not_in_code', n: 1 },
    ])
    expect(coverageRows(data().rows, 'reached').map((r) => r.route_key)).toEqual(['/', '/settings'])
  })
})
