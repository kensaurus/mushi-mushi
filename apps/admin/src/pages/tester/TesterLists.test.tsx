/**
 * @vitest-environment jsdom
 *
 * The tester's two lists when loading fails, and the middle of what an app pays. A list that did
 * not load is not an empty list, and Retry asks again for everything that is missing.
 */
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ down: new Set<string>(), asked: [] as string[], answers: {} as Record<string, unknown> }))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: vi.fn(async (path: string) => {
    state.asked.push(path)
    if (state.down.has(path)) return { ok: false, error: { code: 'DB_ERROR', message: 'The server had a problem.' } }
    return { ok: true, data: state.answers[path] ?? null }
  }),
}))

import { TesterAppsPage } from './TesterAppsPage'
import { TesterSubmissionsPage } from './TesterSubmissionsPage'
import { invalidateApiCache } from '../../lib/supabase'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const APPS = '/v1/tester/apps'
const REPORTS = '/v1/tester/submissions'
const app = (name: string, points: number[]) => ({
  id: `id-${name}`, slug: name.toLowerCase(), name, tagline: null, description: null, heroUrl: null, screenshotsUrls: [], platforms: ['web'],
  webUrl: null, appStoreUrl: null, playStoreUrl: null, publishedAt: '2026-12-01', maxBountyPoints: Math.max(0, ...points),
  bountySchedule: points.map((points_per_event, i) => ({ action: `kind_${i}`, points_per_event, daily_cap: null, lifetime_cap_per_tester: null })),
  reputationMin: 0, targetCountries: null, languages: [], expertiseTags: [], joined: true, joinedAt: null, accepted30d: 0,
  submitted30d: 0, acceptRate30d: null, lastAcceptedAt: null, avgResponseHours: null, mySubmissions: 0, myAccepted: 0,
  myPointsEarned: 0, meetsReputationGate: true, myReputationScore: 0,
})
const report = { id: 's1', appId: 'id-Tally', appName: 'Tally', title: 'Total is wrong', description: 'Steps', status: 'accepted', pointsAwarded: 100, submittedAt: '2026-12-20', reviewedAt: null, reviewerNote: null }

let host: HTMLDivElement
let root: Root
const text = () => host.textContent ?? ''
const settle = async (until: () => boolean) => {
  for (let i = 0; i < 150 && !until(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
  expect(until(), text()).toBe(true)
}
const open = async (Page: ComponentType, path: string) => {
  await act(async () => { root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Page))) })
}
const retry = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry')

beforeEach(() => {
  state.down.clear()
  state.asked.length = 0
  state.answers = { [APPS]: [app('Tally', [100])], [REPORTS]: { items: [report], total: 1 } }
  invalidateApiCache('/v1/')
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('my reports, when loading fails', () => {
  it('does not say that there are no reports, and Retry loads both lists', async () => {
    state.down.add(REPORTS).add(APPS)
    await open(TesterSubmissionsPage, REPORTS)
    await settle(() => Boolean(retry()))
    expect(text()).not.toContain('No reports yet')
    // Whether an app was joined is not known either.
    expect(text()).not.toContain('Join an app first')

    state.down.clear()
    state.asked.length = 0
    await act(async () => { retry()!.click() })
    await settle(() => text().includes('Total is wrong'))
    expect(new Set(state.asked)).toEqual(new Set([REPORTS, APPS]))
    expect(retry()).toBeUndefined()
  })

  it('still shows the reports when only the apps are missing', async () => {
    state.down.add(APPS)
    await open(TesterSubmissionsPage, REPORTS)
    await settle(() => Boolean(retry()) && text().includes('Total is wrong'))
    expect(text()).not.toContain('No reports yet')
  })

  it('says that there are none when the list came back empty', async () => {
    state.answers[REPORTS] = { items: [], total: 0 }
    await open(TesterSubmissionsPage, REPORTS)
    await settle(() => text().includes('No reports yet'))
    expect(retry()).toBeUndefined()
  })
})

describe('the apps to test', () => {
  it('can be asked for again when loading fails', async () => {
    state.down.add(APPS)
    await open(TesterAppsPage, '/tester/apps')
    await settle(() => Boolean(retry()))
    expect(text()).not.toContain('No apps yet')
    // No counts for a list nobody has seen.
    expect(text()).not.toMatch(/All\s*0/)

    state.down.clear()
    await act(async () => { retry()!.click() })
    await settle(() => text().includes('Tally'))
    expect(retry()).toBeUndefined()
  })

  it.each([
    ['an odd number, not in order', [2500, 50, 1000], '1,000'],
    ['an even number: halfway between the two in the middle', [100, 2500, 500, 1000], '750'],
    ['two', [300, 100], '200'],
    ['one', [80], '80'],
  ])('names the middle of what an app pays: %s', async (_name, points, middle) => {
    state.answers[APPS] = [app('Tally', points)]
    await open(TesterAppsPage, '/tester/apps')
    await settle(() => text().includes('Tally'))
    expect(/median ~?([\d,.]+)/.exec(text())?.[1]).toBe(middle)
  })

  it('names no middle when the app lists no payments', async () => {
    state.answers[APPS] = [app('Tally', [])]
    await open(TesterAppsPage, '/tester/apps')
    await settle(() => text().includes('Tally'))
    expect(text()).not.toContain('median')
    expect(text()).not.toContain('NaN')
  })
})
