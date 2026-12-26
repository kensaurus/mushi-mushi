/**
 * @vitest-environment jsdom
 */

/**
 * AI spend: sums that could not be read, or are still being read, never look like an app that has
 * spent nothing. A failed read says so where the numbers stand, with one way to read again.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_COST_STATS } from '../components/cost/types'

const summary = vi.hoisted(() => ({ data: null as unknown, loading: false, error: null as string | null, reload: vi.fn() }))

vi.mock('../lib/usePageData', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  usePageData: (path: string | null) => {
    const rest = { errorCode: null, lastFetchedAt: null, isValidating: false }
    if (path?.includes('/costs/summary')) return { ...summary, ...rest }
    if (path?.includes('/costs/stats')) return { data: { ...EMPTY_COST_STATS, totalCalls: 4000, calls30d: 4000 }, loading: false, error: null, reload: vi.fn(), ...rest }
    return { data: null, loading: false, error: null, reload: vi.fn(), ...rest }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, isOperator: false, isSuperAdmin: false, loading: false, error: null }) }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../lib/supabase', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  apiFetch: vi.fn(async () => ({ ok: true, data: null })),
}))

import { CostPage } from './CostPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(summary, { data: null, loading: false, error: null })
  summary.reload.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const open = (tab: string) =>
  act(async () => root.render(createElement(MemoryRouter, { initialEntries: [`/cost${tab}`] }, createElement(CostPage))))
const unread = () => [...container.querySelectorAll('[data-testid="numbers-unread"]')]
const NOTHING_SPENT = /No AI spend|No daily rollups|No LLM calls yet|No model usage yet|appear here once/

describe('AI spend, sums not read', () => {
  it.each([['', 1], ['?tab=breakdown', 2]])('a failed read says so at %s and can be read again', async (tab, places) => {
    summary.error = 'Could not read LLM spend. Try again in a minute.'
    await open(tab)
    expect(unread()).toHaveLength(places)
    for (const place of unread()) {
      expect(place.textContent).toMatch(/Could not read/)
      act(() => place.querySelector('button')!.click())
    }
    expect(summary.reload).toHaveBeenCalledTimes(places)
    expect(container.textContent).not.toMatch(NOTHING_SPENT)
  })

  it.each(['', '?tab=breakdown'])('a first read that is still running says nothing about the spend at %s', async (tab) => {
    summary.loading = true
    await open(tab)
    expect(container.textContent).not.toMatch(NOTHING_SPENT)
  })

  it.each(['', '?tab=breakdown'])('an app without a call says that there is none at %s', async (tab) => {
    summary.data = []
    await open(tab)
    expect(unread()).toHaveLength(0)
    expect(container.textContent).toMatch(NOTHING_SPENT)
  })
})
