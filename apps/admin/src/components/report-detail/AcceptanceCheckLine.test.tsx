/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/report-detail/AcceptanceCheckLine.test.tsx
 * PURPOSE: D20 on the bug page: the offer before a check exists, each state in plain words, and
 *          the one action each state needs. A check that passed first says it doesn't count.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AcceptanceCheckResponse, AcceptanceCheckView } from '../../lib/acceptanceCheck'

const { pageData, apiFetchMutate, toast, reload } = vi.hoisted(() => ({
  pageData: { current: null as AcceptanceCheckResponse | null },
  apiFetchMutate: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), push: vi.fn(), warn: vi.fn() },
  reload: vi.fn(),
}))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: pageData.current, reload }) }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))

import { AcceptanceCheckLine } from './AcceptanceCheckLine'

const CRITERIA = ['no inline SQL over 20 lines', 'the table is shown before any SQL']
const base: AcceptanceCheckResponse = { ready: true, mode: 'off', siteAddressSet: true, criteria: CRITERIA, criteriaFrom: 'reporter', liveAt: null, check: null }
const check = (over: Partial<AcceptanceCheckView>): AcceptanceCheckView => ({
  id: 'story-1', name: 'Acceptance: x', approvalStatus: 'approved', enabled: true, targetUrl: 'https://app.example.com/fix',
  criteria: CRITERIA, firstResult: null, lastAfterLive: null, state: 'waiting_first', ...over,
})

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  apiFetchMutate.mockReset().mockResolvedValue({ ok: true, data: {} })
  toast.error.mockReset()
  toast.success.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (data: AcceptanceCheckResponse | null) => {
  pageData.current = data
  act(() => root.render(createElement(AcceptanceCheckLine, { projectId: 'p1', reportId: 'r1' })))
}
const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(name))

describe('AcceptanceCheckLine', () => {
  it('offers to make a check from the reporter\'s criteria, and makes it', async () => {
    render(base)
    expect(container.textContent).toContain('The reporter wrote 2 acceptance criteria.')
    expect(container.textContent).toContain('It counts only if it fails before the fix goes live.')
    await act(async () => { button('Make an acceptance check')!.click() })
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/admin/projects/p1/reports/r1/acceptance-check', expect.objectContaining({ method: 'POST' }))
    expect(toast.success).toHaveBeenCalled()
  })

  it('says why it cannot prove a fix that is already live, and asks for an address when none is set', () => {
    render({ ...base, liveAt: '2026-12-01T00:00:00Z' })
    expect(container.textContent).toContain("The fix is already live, so a check made now can't prove it.")
    render({ ...base, siteAddressSet: false })
    expect(container.textContent).toContain("Set your app's web address in Settings")
    expect(button('Make an acceptance check')).toBeUndefined()
  })

  it('shows nothing with no criteria and no check, or before the server is ready', () => {
    render({ ...base, criteria: [], criteriaFrom: null })
    expect(container.textContent).toBe('')
    render({ ...base, ready: false })
    expect(container.textContent).toBe('')
  })

  it('a check that passed first says it does not count', () => {
    render({ ...base, check: check({ state: 'passed_first', firstResult: { status: 'passed', at: '2026-12-01T00:00:00Z', runId: null } }) })
    expect(container.querySelector('[data-state="passed_first"]')?.textContent).toContain("It doesn't count.")
    expect(button('Run now')).toBeUndefined()
  })

  it('a check whose runs cannot finish says so, and offers to run it again', () => {
    render({ ...base, check: check({ state: 'cannot_run' }) })
    expect(container.textContent).toContain("Its runs couldn't finish")
    expect(button('Run now')).toBeDefined()
  })

  it('failed before the fix and passes since: the plain words, no button', () => {
    render({ ...base, check: check({ state: 'confirmed' }) })
    expect(container.textContent).toContain('Failed before the fix and passes since it went live.')
    expect(button('Run now')).toBeUndefined()
  })

  it('a check waiting for approval is approved, then run', async () => {
    render({ ...base, check: check({ state: 'needs_approval', approvalStatus: 'pending_review', enabled: false }) })
    await act(async () => { button('Approve and run')!.click() })
    expect(apiFetchMutate.mock.calls.map((c) => [c[0], (c[1] as { method: string }).method])).toEqual([
      ['/v1/admin/projects/p1/qa-stories/story-1', 'PATCH'],
      ['/v1/admin/projects/p1/qa-stories/story-1/run', 'POST'],
    ])
  })

  it('a failed request says why in plain words', async () => {
    apiFetchMutate.mockResolvedValueOnce({ ok: false, error: { code: 'NOT_RUNNABLE', message: 'x' } })
    render(base)
    await act(async () => { button('Make an acceptance check')!.click() })
    expect(toast.error).toHaveBeenCalledWith('Could not make the check.', expect.stringContaining('may need sign-in'))
  })
})
