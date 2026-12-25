/**
 * Reading a sample on Sign-offs (ADR 0142, owner's review r5): what it proves is said before you start
 * and is never claimed before every sampled fix was read; a fault ends it; accepting needs the check.
 */
// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: Record<string, unknown> }> }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null }) }))
vi.mock('../../lib/supabase', () => ({
  apiFetch: async (path: string, init?: { body?: string }) => {
    api.calls.push({ path, body: JSON.parse(init?.body ?? '{}') })
    return { ok: true, data: {} }
  },
}))
const asked = vi.hoisted(() => ({ titles: [] as string[] }))
vi.mock('../security/VerifyItsYouDialog', () => ({
  useVerifyItsYou: () => ({
    dialog: null,
    ask: async (r: { title: string }) => {
      asked.titles.push(r.title)
      return 'verified'
    },
  }),
}))

import { SampleReading } from './SampleReading'
import { heldPersonWords, heldRowsShown, heldRowState, heldUnread } from '../../lib/heldFixes'
import type { SampleRun, SampleView } from '../../lib/heldSample'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const P = '22222222-2222-4222-8222-222222222222'
const run = (over: Partial<SampleRun> = {}): SampleRun => ({ id: 'run1', population: 44, sampleSize: 19, limit: 0.1, atMost: 4, readCount: 6, state: 'reading', attemptIds: ['a'], ...over })
const view = (r: SampleRun | null, population = 44): SampleView => ({ population, options: population ? [{ limit: 0.1, sampleSize: 19, atMost: 4 }, { limit: 0.05, sampleSize: 28, atMost: 2 }] : [], run: r })

let container: HTMLDivElement
let root: Root
const changed = vi.fn()
beforeEach(() => {
  api.calls = []
  asked.titles = []
  changed.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const show = (v: SampleView) => act(async () => root.render(createElement(SampleReading, { projectId: P, view: v, onShow: () => {}, onChanged: changed })))
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('SampleReading', () => {
  it('says what each size proves before you start, and starts the one chosen', async () => {
    await show(view(null))
    expect(container.textContent).toContain('44 low and medium risk fixes wait unread')
    expect(container.textContent).toContain('if none is faulty: 95% sure at most 4 of the 44 are faulty')
    expect(container.textContent).toContain('if none is faulty: 95% sure at most 2 of the 44 are faulty')
    expect(comprehensionProblems(container)).toEqual([])
    await act(async () => q('sign-offs-sample-start-10')!.click())
    expect(api.calls[0]).toMatchObject({ path: `/v1/admin/projects/${P}/held-fixes/sample`, body: { limit: 0.1 } })
    expect(changed).toHaveBeenCalled()
  })

  it('while reading nothing is proven and nothing can be accepted', async () => {
    await show(view(run()))
    expect(q('sign-offs-sample-claim')!.textContent).toBe('If none is faulty: 95% sure at most 4 of the 44 are faulty. Nothing is proven yet.')
    expect(q('sign-offs-sample-accept')).toBeNull()
  })

  it('a fault proves nothing about the rest', async () => {
    await show(view(run({ state: 'fault_found' })))
    expect(container.textContent).toContain('the sample proves nothing')
    expect(container.textContent).not.toContain('95%')
    expect(q('sign-offs-sample-accept')).toBeNull()
  })

  it('read and clean: the rest is accepted only after "Verify it\'s you"', async () => {
    await show(view(run({ state: 'ready', readCount: 19 })))
    expect(q('sign-offs-sample-claim')!.textContent).toBe('None is faulty: 95% sure at most 4 of the 44 are faulty.')
    const button = q('sign-offs-sample-accept')!
    expect(button.textContent).toContain('Accept the other 25 without reading')
    await act(async () => button.click())
    expect(asked.titles).toEqual(["Verify it's you: accept 25 without reading"])
    expect(api.calls[0]).toMatchObject({ path: `/v1/admin/projects/${P}/held-fixes/sample/run1/accept`, body: { personProof: true } })
  })

  it('nothing to sample: nothing shown', async () => {
    await show(view(null, 0))
    expect(container.textContent).toBe('')
  })
})

describe('a fix nobody read', () => {
  it('accepted without reading is settled and never drawn as read', () => {
    for (const person of ['accepted_unread', 'accepted_sample'] as const) {
      expect(heldUnread({ person })).toBe(false)
      expect(heldRowState({ person })).toBe('not_checked')
      expect(heldPersonWords({ person, pending: false })).toMatch(/without reading it|Nobody read it/)
    }
    expect(heldUnread({ person: null, reverted: true })).toBe(false)
  })

  it('the sample filter shows exactly the sampled fixes, read or not', () => {
    const rows = [{ attemptId: 'a', person: 'cleared' }, { attemptId: 'b', person: null }] as unknown as Parameters<typeof heldRowsShown>[0]
    expect(heldRowsShown(rows, 'sample', null, new Set(['a'])).map((r) => r.attemptId)).toEqual(['a'])
    expect(heldRowsShown(rows, 'unread', null).map((r) => r.attemptId)).toEqual(['b'])
  })
})
