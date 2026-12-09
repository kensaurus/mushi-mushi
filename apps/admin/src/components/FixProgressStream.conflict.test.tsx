/**
 * Owner's live walk 2026-12-09 (F4): the fix card's CI pill read "CI passed" for a PR GitHub marked
 * CONFLICTING with its base. With the bug page's read of that PR, it says "Conflicts with main".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../lib/supabase', () => ({ apiFetch: api.fetch }))
vi.mock('../lib/usePlatformIntegrations', () => ({ usePlatformIntegrations: () => ({ traceUrl: () => null }) }))

import { FixProgressStream } from './FixProgressStream'
import type { DispatchState } from '../lib/dispatchFix'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  api.fetch.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

let n = 0
async function renderWith(prConflict: { fixId: string; mergeableState: string | null; baseRef: string | null } | null) {
  n += 1
  api.fetch.mockResolvedValue({
    ok: true,
    data: { fixes: [{ id: 'f1', agent: 'cursor_cloud', status: 'completed', started_at: '2026-12-08T00:00:00Z', pr_url: 'https://github.com/o/r/pull/7', pr_number: 7, pr_state: 'open', check_run_conclusion: 'success' }] },
  })
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(FixProgressStream, { reportId: `r${n}`, dispatchState: { status: 'idle' } as unknown as DispatchState, prConflict })))
  })
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

describe('FixProgressStream CI pill (F4)', () => {
  it('says "Conflicts with main" for a PR that conflicts with its base', async () => {
    await renderWith({ fixId: 'f1', mergeableState: 'dirty', baseRef: 'main' })
    expect(container.textContent).toContain('Conflicts with main')
    expect(container.textContent).not.toContain('CI passed')
  })

  it('keeps "CI passed" for a mergeable PR, or another attempt', async () => {
    await renderWith({ fixId: 'f1', mergeableState: 'clean', baseRef: 'main' })
    expect(container.textContent).toContain('CI passed')
    await renderWith({ fixId: 'other', mergeableState: 'dirty', baseRef: 'main' })
    expect(container.textContent).toContain('CI passed')
  })
})
