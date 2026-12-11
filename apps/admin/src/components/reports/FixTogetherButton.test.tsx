/**
 * @vitest-environment jsdom
 *
 * "Fix selected together" (ADR 0111) on the Bugs bulk bar: one question
 * (who fixes them), one main action, then the result in the same dialog: what
 * went in, what was skipped and why, what happens next.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const state = vi.hoisted(() => ({
  lanes: null as unknown,
  // The app's fix agent (GET .../fix-agent): the server always resolves one; claude_code is the default.
  agent: 'claude_code' as string | null,
  calls: [] as Array<{ path: string; body: string | undefined }>,
  answer: null as unknown,
}))

vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.endsWith('/fix-agent') ? (state.agent ? { agent: state.agent } : null) : state.lanes,
    loading: false,
    error: null,
    reload: () => {},
  }),
}))
vi.mock('../../lib/supabase', () => ({
  apiFetchMutate: async (path: string, init?: { body?: string }) => {
    state.calls.push({ path, body: init?.body })
    return state.answer
  },
}))

import { FixTogetherButton } from './FixTogetherButton'
import { fixTogetherHeadline, fixTogetherRows } from '../../lib/fixTogether'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.calls = []
  state.agent = 'claude_code'
  state.lanes = {
    hosts: [
      { id: 'h1', mine: true, revoked: false, canFixTogether: true },
      { id: 'h2', mine: true, revoked: false, canFixTogether: false },
    ],
    lanes: [
      { id: 'l1', hostId: 'h1', projectId: 'p1', name: 'glot-a', config: { mode: 'fix' } },
      { id: 'l2', hostId: 'h2', projectId: 'p1', name: 'old-box', config: { mode: 'fix' } },
    ],
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const titles: Record<string, string> = { r1: 'Pay button dead', r2: 'Total wrong', r3: 'Old crash' }
const mount = (ids: string[], onStarted = vi.fn()) =>
  act(async () =>
    root.render(createElement(MemoryRouter, null, createElement(FixTogetherButton, { projectId: 'p1', reportIds: ids, titleOf: (id: string) => titles[id] ?? id, onStarted }))),
  )
const q = (sel: string) => document.body.querySelector(sel) as HTMLElement | null

describe('FixTogetherButton', () => {
  it('shows only for two or more findings', async () => {
    await mount(['r1'])
    expect(q('[data-testid="bulk-fix-together"]')).toBeNull()
    await mount(['r1', 'r2'])
    expect(q('[data-testid="bulk-fix-together"]')!.textContent).toBe('Fix selected together')
  })

  it('asks who fixes them, picks the worker that can, and offers an older one only with how to update it', async () => {
    await mount(['r1', 'r2'])
    await act(async () => q('[data-testid="bulk-fix-together"]')!.click())
    const who = q('[data-testid="fix-together-who"]')!
    const radios = [...who.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
    expect(radios.map((r) => [r.checked, r.disabled])).toEqual([[true, false], [false, true], [false, false]])
    expect(who.textContent).toContain('Your worker: glot-a')
    expect(who.textContent).toContain('update Mushi Mushi on that machine to use it')
    expect(who.textContent).toContain('Mushi Mushi (Claude)')
  })

  it('starts one request and turns into the result: what went in, what was skipped and why', async () => {
    const onStarted = vi.fn()
    state.answer = {
      ok: true,
      data: { via: 'worker', lane: { id: 'l1', name: 'glot-a' }, groups: [{ leadReportId: 'r1', reportIds: ['r1', 'r2'] }], skipped: [{ reportId: 'r3', code: 'already_fixing', reason: 'Already being fixed in PR #41.' }], splitReason: null, notStarted: [] },
    }
    await mount(['r1', 'r2', 'r3'], onStarted)
    await act(async () => q('[data-testid="bulk-fix-together"]')!.click())
    await act(async () => q('[data-testid="fix-together-start"]')!.click())
    expect(state.calls).toEqual([{ path: '/v1/admin/projects/p1/fixes/together', body: JSON.stringify({ reportIds: ['r1', 'r2', 'r3'], via: 'worker', laneId: 'l1' }) }])
    expect(q('[data-testid="fix-together-headline"]')!.textContent).toBe('One pull request for 2 findings, on your worker lane glot-a. 1 finding skipped.')
    const rows = [...document.body.querySelectorAll('[data-testid="fix-together-row"]')].map((r) => [r.getAttribute('data-outcome'), r.textContent])
    expect(rows).toEqual([
      ['started', 'Going in Pay button dead — The pull request, with 1 other finding.'],
      ['started', 'Going in Total wrong — The pull request, with 1 other finding.'],
      ['skipped', 'Skipped Old crash — Already being fixed in PR #41.'],
    ])
    expect(q('[data-testid="fix-together-open-fixes"]')).not.toBeNull()
    expect(onStarted).toHaveBeenCalledTimes(1)
  })

  // 2026-12-10: a team member with no machine of their own may send it to the app's lanes.
  it("offers a member with no lane of their own the app's lanes on teammates' machines, and says whose", async () => {
    state.lanes = {
      hosts: [
        { id: 'h9', hostname: 'kenji-box', mine: false, revoked: false, canFixTogether: true },
        { id: 'h8', hostname: 'gone-box', mine: false, revoked: true, canFixTogether: true },
      ],
      lanes: [
        { id: 'l9', hostId: 'h9', projectId: 'p1', name: 'glot-team', config: { mode: 'fix' } },
        { id: 'l8', hostId: 'h8', projectId: 'p1', name: 'glot-gone', config: { mode: 'fix' } },
        { id: 'l7', hostId: 'h9', projectId: 'p2', name: 'other-app', config: { mode: 'fix' } },
      ],
    }
    state.answer = { ok: true, data: { via: 'worker', lane: { id: 'l9', name: 'glot-team', mine: false }, groups: [{ leadReportId: 'r1', reportIds: ['r1', 'r2'] }], skipped: [], splitReason: null, notStarted: [] } }
    await mount(['r1', 'r2'])
    await act(async () => q('[data-testid="bulk-fix-together"]')!.click())
    const who = q('[data-testid="fix-together-who"]')!
    expect([...who.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((r) => r.checked)).toEqual([true, false])
    expect(who.textContent).toContain('Team worker: glot-team')
    expect(who.textContent).toContain('on kenji-box')
    expect(who.textContent).not.toContain('glot-gone')
    expect(who.textContent).not.toContain('other-app')
    await act(async () => q('[data-testid="fix-together-start"]')!.click())
    expect(state.calls).toEqual([{ path: '/v1/admin/projects/p1/fixes/together', body: JSON.stringify({ reportIds: ['r1', 'r2'], via: 'worker', laneId: 'l9' }) }])
    expect(q('[data-testid="fix-together-headline"]')!.textContent).toBe("One pull request for 2 findings, on the team's worker lane glot-team.")
    expect(q('[data-testid="fix-together-result"]')!.textContent).toContain('That worker takes it after what it is working on now.')
  })

  it('says what went wrong and stays on the question when the request fails', async () => {
    state.answer = { ok: false, error: { code: 'WORKER_TOO_OLD', message: 'The machine behind lane glot-a runs a Mushi CLI that fixes one report at a time.' } }
    await mount(['r1', 'r2'])
    await act(async () => q('[data-testid="bulk-fix-together"]')!.click())
    await act(async () => q('[data-testid="fix-together-start"]')!.click())
    expect(q('[data-testid="fix-together-error"]')!.textContent).toMatch(/fixes one report at a time/)
    expect(q('[data-testid="fix-together-start"]')).not.toBeNull()
  })
})

describe('the result words', () => {
  const base = { via: 'cloud' as const, lane: null, agent: 'claude_code', skipped: [], splitReason: null, notStarted: [] }
  it('counts pull requests and findings, never fixes', () => {
    expect(fixTogetherHeadline({ ...base, groups: [{ leadReportId: 'a', reportIds: ['a', 'b', 'c', 'd'] }, { leadReportId: 'e', reportIds: ['e', 'f', 'g'] }] })).toBe('2 pull requests for 7 findings, on Mushi Mushi (Claude).')
    expect(fixTogetherHeadline({ ...base, groups: [], notStarted: [{ reportIds: ['a'], reason: 'x' }] })).toBe('Nothing started. See why below.')
  })
  it('numbers the pull requests when there are several', () => {
    const rows = fixTogetherRows({ ...base, groups: [{ leadReportId: 'a', reportIds: ['a', 'b'] }, { leadReportId: 'c', reportIds: ['c'] }] }, (id) => id)
    expect(rows.map((r) => r.detail)).toEqual(['Pull request 1 of 2, with 1 other finding.', 'Pull request 1 of 2, with 1 other finding.', 'Pull request 2 of 2, on its own.'])
  })
})

// Copy honesty (2026-12-07): the picker's cloud choice said "Mushi cloud" on an app whose fix agent is
// Cursor. It names the app's own agent now, from the same field and label as the result line.
describe('FixTogetherButton cloud choice', () => {
  const cloudLabel = async () => {
    await mount(['r1', 'r2'])
    await act(async () => q('[data-testid="bulk-fix-together"]')!.click())
    return q('[data-testid="fix-together-cloud-label"]')?.textContent ?? null
  }

  it('names Cursor Cloud when the app fixes with the Cursor Cloud agent', async () => {
    state.agent = 'cursor_cloud'
    expect(await cloudLabel()).toBe('Cursor Cloud')
  })

  it("names Mushi Mushi's own fix worker by its one name (walk r9 NEW 10: not \"Mushi cloud\")", async () => {
    state.agent = 'claude_code'
    expect(await cloudLabel()).toBe('Mushi Mushi (Claude)')
  })

  it('uses a neutral name when the agent is not known yet', async () => {
    state.agent = null
    expect(await cloudLabel()).toBe('Cloud agent')
  })
})
