/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/useDispatchPreflight.noApp.test.tsx
 * PURPOSE: With no app there is nothing to check, so the preflight is not loading.
 *          It started at `loading: true` and its effect returned before the first read when
 *          there was no project, so the flag never cleared: Connect's GitHub step said
 *          "Checking…" after the page settled (Screens check r8, run b8b5a817, /connect,
 *          "GitHub remains in a checking state after the page settles").
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({ fetches: 0 }))

vi.mock('./supabase', () => ({
  apiFetch: vi.fn(async () => {
    s.fetches += 1
    return { ok: true, data: { ready: false, checks: [], repoUrl: null } }
  }),
  supabase: {
    channel: () => {
      const ch = { on: () => ch, subscribe: () => ch }
      return ch
    },
    removeChannel: async () => undefined,
  },
}))

import { useDispatchPreflight, type PreflightState } from './useDispatchPreflight'

let host: HTMLDivElement
let root: Root
let seen: PreflightState | null = null

function Probe({ projectId }: { projectId: string | null }) {
  seen = useDispatchPreflight(projectId)
  return null
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  s.fetches = 0
  seen = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('useDispatchPreflight with no app', () => {
  it('is not loading and reads nothing', async () => {
    await act(async () => {
      root.render(createElement(Probe, { projectId: null }))
    })
    expect(seen?.loading).toBe(false)
    expect(seen?.ready).toBe(false)
    expect(s.fetches).toBe(0)
  })

  it('with an app it loads, then answers', async () => {
    await act(async () => {
      root.render(createElement(Probe, { projectId: '1000000f-0000-4000-8000-000000000000' }))
    })
    expect(s.fetches).toBeGreaterThan(0)
    expect(seen?.loading).toBe(false)
  })

  it('an app removed from the page stops loading at once', async () => {
    await act(async () => {
      root.render(createElement(Probe, { projectId: '1000000f-0000-4000-8000-000000000000' }))
    })
    await act(async () => {
      root.render(createElement(Probe, { projectId: null }))
    })
    expect(seen?.loading).toBe(false)
  })
})
