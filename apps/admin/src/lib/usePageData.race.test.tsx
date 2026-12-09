/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/usePageData.race.test.tsx
 * PURPOSE: Owner's live walk 2026-12-09 (F7, F11): after Close PR the bug page's status, and after a
 *          close the Security page's "N open findings", stayed stale until a manual reload. One cause
 *          on the console's side: a read still out when the page reloaded could answer after the
 *          reload's read and put the old data back. Only the newest read writes the page's data.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageDataState } from './usePageData'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('./supabase', () => ({ apiFetch: api.apiFetch }))
vi.mock('./activeProject', () => ({ useActiveProjectSignal: () => 'p1', useProjectDataEpoch: () => 0 }))
vi.mock('./activeOrg', () => ({ useActiveOrgSignal: () => 'o1' }))

import { usePageData } from './usePageData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let latest: PageDataState<{ n: number }> | null = null

function Harness() {
  latest = usePageData<{ n: number }>('/v1/admin/reports/r1')
  return null
}

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  api.apiFetch.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('usePageData: the newest read wins', () => {
  it('an older read that answers after a reload never puts the old data back', async () => {
    const older = deferred<{ ok: true; data: { n: number } }>()
    const newer = deferred<{ ok: true; data: { n: number } }>()
    api.apiFetch.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    await act(async () => root.render(createElement(Harness)))
    // The action landed; the page reloads while the first read is still out.
    await act(async () => latest!.reload())
    expect(api.apiFetch).toHaveBeenCalledTimes(2)
    await act(async () => newer.resolve({ ok: true, data: { n: 2 } }))
    expect(latest?.data).toEqual({ n: 2 })
    await act(async () => older.resolve({ ok: true, data: { n: 1 } }))
    expect(latest?.data).toEqual({ n: 2 })
    expect(latest?.loading).toBe(false)
  })

  it('a reload after the first answer still replaces it', async () => {
    api.apiFetch.mockResolvedValueOnce({ ok: true, data: { n: 1 } }).mockResolvedValueOnce({ ok: true, data: { n: 2 } })
    await act(async () => root.render(createElement(Harness)))
    expect(latest?.data).toEqual({ n: 1 })
    await act(async () => latest!.reload())
    expect(latest?.data).toEqual({ n: 2 })
  })
})
