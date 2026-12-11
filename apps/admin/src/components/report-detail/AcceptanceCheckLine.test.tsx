/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/report-detail/AcceptanceCheckLine.test.tsx
 * PURPOSE: D20 on the bug page: the offer before a check exists, each state in plain words, and
 *          the one action each state needs. A check that passed first says it doesn't count. A
 *          check no person approved says it counts once a person approves it, and Approve records
 *          who (the lead's decision 2026-12-09). The triage setting is a link to Settings.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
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
const base: AcceptanceCheckResponse = { ready: true, mode: 'off', canApprove: true, siteAddressSet: true, criteria: CRITERIA, criteriaFrom: 'reporter', liveAt: null, check: null }
const check = (over: Partial<AcceptanceCheckView>): AcceptanceCheckView => ({
  id: 'story-1', name: 'Acceptance: x', approvalStatus: 'approved', enabled: true, targetUrl: 'https://app.example.com/fix',
  criteria: CRITERIA, firstResult: null, lastAfterLive: null, approvedAt: '2026-12-01T00:00:00Z', state: 'waiting_first', ...over,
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
  act(() => root.render(createElement(MemoryRouter, null, createElement(AcceptanceCheckLine, { projectId: 'p1', reportId: 'r1' }))))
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

  it('names no reporter when a check filed the report (r8 walk #50, report 561d9f4b "No user · Mushi Mushi check")', () => {
    pageData.current = { ...base, criteria: ['https://kensaur.us/cheezu answers 200'] }
    act(() => root.render(createElement(MemoryRouter, null, createElement(AcceptanceCheckLine, { projectId: 'p1', reportId: 'r1', byPerson: false }))))
    expect(container.textContent).toContain('This report lists one acceptance criterion.')
    expect(container.textContent).not.toContain('The reporter wrote')
    pageData.current = { ...base, criteriaFrom: 'expected', criteria: ['It answers 200'] }
    act(() => root.render(createElement(MemoryRouter, null, createElement(AcceptanceCheckLine, { projectId: 'p1', reportId: 'r1', byPerson: false }))))
    expect(container.textContent).not.toMatch(/the reporter/i)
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

  it('a check waiting in review is approved by a person (who and when), which also runs it', async () => {
    render({ ...base, check: check({ state: 'needs_approval', approvalStatus: 'pending_review', enabled: false, approvedAt: null }) })
    expect(container.textContent).toContain('Waiting for a person to approve it.')
    // The state line already asks for it: no second line.
    expect(container.querySelector('[data-testid="acceptance-needs-person"]')).toBeNull()
    await act(async () => { button('Approve and run')!.click() })
    expect(apiFetchMutate.mock.calls.map((c) => [c[0], (c[1] as { method: string }).method])).toEqual([
      ['/v1/admin/projects/p1/reports/r1/acceptance-check/approve', 'POST'],
    ])
    expect(toast.success).toHaveBeenCalledWith('Approved. Its first run has started.')
  })

  it('a check triage made in auto mode runs, but counts once a person approves it', async () => {
    render({ ...base, check: check({ state: 'caught_bug', approvedAt: null, firstResult: { status: 'failed', at: '2026-12-01T00:00:00Z', runId: null } }) })
    expect(container.querySelector('[data-testid="acceptance-needs-person"]')?.textContent).toBe('Counts once a person approves it.')
    await act(async () => { button('Approve')!.click() })
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/admin/projects/p1/reports/r1/acceptance-check/approve', expect.objectContaining({ method: 'POST' }))
    expect(toast.success).toHaveBeenCalledWith('Approved. It now counts.')
  })

  it('an approved check says nothing about approval; a check that can never count is not offered for approval', () => {
    render({ ...base, check: check({ state: 'confirmed' }) })
    expect(container.querySelector('[data-testid="acceptance-needs-person"]')).toBeNull()
    expect(button('Approve')).toBeUndefined()
    render({ ...base, check: check({ state: 'passed_first', approvedAt: null }) })
    expect(container.querySelector('[data-testid="acceptance-needs-person"]')).toBeNull()
    expect(button('Approve')).toBeUndefined()
  })

  it('a viewer sees the line but no buttons', () => {
    render({ ...base, canApprove: false, check: check({ state: 'cannot_run', approvedAt: null }) })
    expect(container.textContent).toContain('Counts once a person approves it.')
    expect(container.querySelectorAll('button')).toHaveLength(0)
    render({ ...base, canApprove: false })
    expect(button('Make an acceptance check')).toBeUndefined()
  })

  it('the triage setting is a one-line link to Settings, not a control here', () => {
    render({ ...base, mode: 'review' })
    expect(container.querySelector('select')).toBeNull()
    expect(container.textContent).toContain('Made at triage: Review.')
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/settings?tab=tools#acceptance-checks')
  })

  it('a failed request says why in plain words', async () => {
    apiFetchMutate.mockResolvedValueOnce({ ok: false, error: { code: 'NOT_RUNNABLE', message: 'x' } })
    render(base)
    await act(async () => { button('Make an acceptance check')!.click() })
    expect(toast.error).toHaveBeenCalledWith('Could not make the check.', expect.stringContaining('may need sign-in'))
  })
})
