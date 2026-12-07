/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/usePageData.linkedApp.test.tsx
 * PURPOSE: A link to another app than the last one reads each panel once.
 *
 * 2026-12-07, live: one cold load of /security?project=B with app A stored read five routes
 * twice. API calls already went out for B (the URL wins); then the switcher stored B, and every
 * usePageData hook took that for an app switch. Uses the real activeProject store.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('./supabase', () => ({ apiFetch: h.apiFetch }))
vi.mock('./activeOrg', () => ({ useActiveOrgSignal: () => 'o1' }))

import { ACTIVE_PROJECT_STORAGE_KEY, getActiveProjectIdForApi, pickActiveProject, setActiveProjectIdSnapshot } from './activeProject'
import { resetPageDataThrottle, usePageData } from './usePageData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c'
let root: Root
/** The app each read went out for. */
let readFor: Array<string | null> = []

function Panel() {
  usePageData('/v1/admin/settings')
  return null
}

async function settle(ms = 2_000): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function mount(search: string): Promise<void> {
  window.history.replaceState(null, '', `/security${search}`)
  await act(async () => root.render(createElement(Panel)))
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  resetPageDataThrottle()
  readFor = []
  h.apiFetch.mockReset()
  h.apiFetch.mockImplementation(async () => {
    readFor.push(getActiveProjectIdForApi())
    return { ok: true, data: {} }
  })
  window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, A)
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.useRealTimers()
})

it('reads once when the switcher stores the app the link already named', async () => {
  await mount(`?project=${B}`)
  act(() => setActiveProjectIdSnapshot(B))
  await settle()
  expect(readFor).toEqual([B])
})

it('a person switching app still refetches, for the new app, once', async () => {
  await mount(`?project=${B}`)
  act(() => pickActiveProject(C))
  window.history.replaceState(null, '', `/security?project=${C}`)
  await settle()
  expect(readFor).toEqual([B, C])
})

it('with no app in the URL, a stored switch refetches as before', async () => {
  await mount('')
  act(() => setActiveProjectIdSnapshot(B))
  await settle()
  expect(readFor).toEqual([A, B])
})

it('an in-app link to another app refetches when the switcher stores it', async () => {
  await mount(`?project=${A}`)
  window.history.replaceState(null, '', `/security?project=${B}`)
  act(() => setActiveProjectIdSnapshot(B))
  await settle()
  expect(readFor).toEqual([A, B])
})
