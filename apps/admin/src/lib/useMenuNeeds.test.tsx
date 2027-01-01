/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/useMenuNeeds.test.tsx
 * PURPOSE: The menu's list is there on every page, costs one read per app and minute, and is never another app's.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Answer = { data: unknown; error: string | null; lastFetchedAt?: string }
const state = vi.hoisted(() => ({ answers: new Map<string, unknown>(), asked: [] as string[], reloads: 0 }))

vi.mock('./usePageData', () => ({
  usePageData: (path: string | null) => {
    const a = path ? (state.answers.get(path) as Answer | undefined) : undefined
    if (path && !state.asked.includes(path)) state.asked.push(path)
    return { data: a?.data ?? null, error: a?.error ?? null, loading: !!path && !a, isValidating: !!path && !a, lastFetchedAt: a?.lastFetchedAt ?? null, reload: () => { if (path?.includes('/home')) state.reloads++ } }
  },
}))
vi.mock('./useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, isOperator: false, loading: false, error: null }) }))
vi.mock('./useSetupStatus', () => ({ useSetupStatus: () => ({ data: {}, error: null, activeProject: null, selectors: { done: true }, isStepIncomplete: () => false }) }))
vi.mock('./startingPoint', () => ({ useActiveGoal: () => null, useGoalFirstStepDone: () => false }))

import { wroteSomething } from './iconNumber'
import { forgetNeeds, publishNeeds, publishBugs, type NeedsSummary } from './needsYouStore'
import { useMenuNeeds, type MenuNeeds } from './useMenuNeeds'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const path = (id: string) => `/v1/admin/projects/${id}/home?view=needs`
const section = (data: unknown) => ({ status: 'ok', data, connect: null, error: null })

function answer(id: string, rows: number, over: { home?: Answer; security?: Answer; held?: Answer } = {}) {
  const at = new Date(Date.now()).toISOString()
  const items = Array.from({ length: rows }, (_, i) => ({ id: `r${i}`, impact: 50, text: `Thing ${i} of ${id.slice(0, 1)}.`, action: { label: 'Open', to: '/x' } }))
  state.answers.set(path(id), over.home ?? { data: { needsYou: section(items), fixFirst: section([]), ownerGates: [], partial: [] }, error: null, lastFetchedAt: at })
  state.answers.set(`/v1/admin/projects/${id}/security-line`, over.security ?? { data: { open: 0 }, error: null })
  state.answers.set(`/v1/admin/projects/${id}/held-fixes?view=counts`, over.held ?? { data: { counts: { unreviewed: 0, highUnreviewed: 0, leadUnreviewed: 0 } }, error: null })
}

let root: Root
let got: MenuNeeds
const Probe = ({ app, at }: { app: string | null; at: string }) => {
  got = useMenuNeeds(app, { pathname: at })
  return null
}
const go = async (app: string | null, at: string) => {
  await act(async () => root.render(createElement(Probe, { app, at })))
}
const words = () => got.summary?.needs.map((n) => n.words)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2027-01-01T10:00:00Z'))
  forgetNeeds()
  state.answers.clear()
  state.asked = []
  state.reloads = 0
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

describe('the menu\'s list', () => {
  it('is there on a page opened before Home, from three reads, and stays while you move for a minute', async () => {
    answer(A, 2)
    await go(A, '/reports')
    expect(words()).toEqual(['Thing 0 of 1', 'Thing 1 of 1'])
    expect(state.asked).toHaveLength(3)
    await go(A, '/releases')
    await go(A, '/fixes')
    expect(state.reloads).toBe(0)
    vi.setSystemTime(new Date('2027-01-01T10:01:05Z'))
    await go(A, '/credits')
    expect(state.reloads).toBe(1)
  })

  it('on Home asks for nothing and says what Home says; Home\'s answer is good for the next page', async () => {
    const said: NeedsSummary = { needs: [{ id: 'x', count: 2, words: 'bugs need you', to: '/fixes' }], unread: false, partial: false, securityOpen: 0 }
    await go(A, '/dashboard')
    expect(got.summary).toBeNull()
    await act(async () => {
      publishNeeds(A, said)
      publishBugs(A, { open: 3, fixing: 0, live: 8, confirmed: 0, days: 30 })
    })
    expect(got.summary).toEqual(said)
    await go(A, '/reports')
    expect(got.summary).toEqual(said)
    expect(got.way).toMatchObject({ open: 3, live: 8 })
    expect(state.asked).toEqual([])
  })

  it('left before Home had counted its bugs, the next page asks at once: the list is fresh, the four numbers are missing', async () => {
    await go(A, '/dashboard')
    await act(async () => publishNeeds(A, { needs: [], unread: false, partial: false, securityOpen: 0 }))
    answer(A, 0, { home: { data: { needsYou: section([]), fixFirst: section([]), ownerGates: [], partial: [], bugs: { waiting: { counts: { critical: 0, high: 2, medium: 0, low: 0, unrated: 0 }, total: 2 }, fixing: 1, shipped: { windowDays: 30, detail: { confirmed: 4, not_seen: 1, no_chance: 2 } } } }, error: null, lastFetchedAt: new Date(Date.now()).toISOString() } })
    await go(A, '/reports')
    expect(state.asked).toContain(path(A))
    expect(got.way).toEqual({ open: 2, fixing: 1, live: 3, confirmed: 4, days: 30 })
    // A later read that fails does not take the numbers away.
    state.answers.set(path(A), { data: null, error: 'down' })
    await go(A, '/releases')
    expect(got.way).toMatchObject({ open: 2 })
  })

  it('a read that failed, or an older server without the numbers, says so and is not asked again and again', async () => {
    answer(A, 0)
    await go(A, '/reports')
    await go(A, '/releases')
    expect(got.way).toEqual({ open: null, fixing: null, live: null, confirmed: null, days: null })
    expect(state.reloads).toBe(0)
  })

  it('never shows one app\'s list for another', async () => {
    answer(A, 1)
    await go(A, '/reports')
    expect(words()).toEqual(['Thing 0 of 1'])
    await go(B, '/reports')
    expect(got.summary).toBeNull()
    answer(B, 1)
    await go(B, '/reports')
    expect(words()).toEqual(['Thing 0 of 2'])
    await go(A, '/reports')
    expect(words()).toEqual(['Thing 0 of 1'])
  })

  it('counts again once, a moment after something was changed', async () => {
    answer(A, 1)
    await go(A, '/reports')
    await act(async () => {
      wroteSomething()
      vi.advanceTimersByTime(1_000)
      wroteSomething()
      vi.advanceTimersByTime(2_900)
    })
    expect(state.reloads).toBe(0)
    await act(async () => void vi.advanceTimersByTime(200))
    expect(state.reloads).toBe(1)
  })

  it('a read that failed is said, and never reads as nothing', async () => {
    answer(A, 0, { home: { data: null, error: 'down' } })
    await go(A, '/reports')
    expect(got.summary).toMatchObject({ needs: [], unread: true })
    answer(B, 0, { security: { data: null, error: 'down' } })
    await go(B, '/reports')
    expect(got.summary).toMatchObject({ needs: [], unread: false, partial: true })
  })
})
