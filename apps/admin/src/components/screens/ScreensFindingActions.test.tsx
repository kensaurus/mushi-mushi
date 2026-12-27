/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/screens/ScreensFindingActions.test.tsx
 * PURPOSE: A finding has somewhere to go (owner's re-check 2026-12-01, R5):
 *          Confirm, Not a problem with a reason ("capture fault" first) and a
 *          note, Make it a bug, and an address that opens it again. A marked
 *          finding says what it was marked and when.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetchMutate: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.apiFetchMutate }))

import { findingAddress, markLine, ScreensFindingActions } from './ScreensFindingActions'
import type { UxScorecardCause } from '../../lib/uxScorecard'

const P = '1000000f-0000-4000-8000-000000000000'
const RUN = '20261201-142040-q6jr'
const cause = (over: Partial<UxScorecardCause> = {}): UxScorecardCause => ({
  patternKey: 'ux:hierarchy:shared-feedback-widget',
  dimension: 'hierarchy',
  severity: 'medium',
  kind: 'shared',
  title: 'Feedback panel covers reading content (Shared feedback widget)',
  problem: 'p',
  fix: 'f',
  pages: [],
  confidence: 0.9,
  evidenceSeen: true,
  ...over,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.apiFetchMutate.mockReset()
  mocks.apiFetchMutate.mockResolvedValue({ ok: true, data: {} })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = (c: UxScorecardCause, onChanged = vi.fn()) => {
  act(() => root.render(createElement(MemoryRouter, null, createElement(ScreensFindingActions, { projectId: P, runId: RUN, cause: c, screenKey: '/en/ch-21', onChanged }))))
  return onChanged
}
const byTest = (id: string) => (host.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? document.querySelector<HTMLElement>(`[data-testid="${id}"]`))!

describe('a finding’s verdict', () => {
  it('"Not a problem" asks why, capture fault first, and saves it with the note', async () => {
    const onChanged = mount(cause())
    await act(async () => byTest('finding-not-a-problem').click())
    expect(byTest('finding-why').textContent).toContain('Capture fault')
    const note = document.querySelector<HTMLInputElement>('[data-testid="finding-note"]')!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(note, 'Our own sheet was open')
      note.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => byTest('finding-save-not-a-problem').click())
    const [path, init] = mocks.apiFetchMutate.mock.calls[0]!
    expect(path).toBe(`/v1/admin/projects/${P}/ux-scorecard-marks`)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({
      patternKey: 'ux:hierarchy:shared-feedback-widget',
      dimension: 'hierarchy',
      title: 'Feedback panel covers reading content (Shared feedback widget)',
      verdict: 'not_a_problem',
      reason: 'capture_fault',
      note: 'Our own sheet was open',
      run: RUN,
      screen: '/en/ch-21',
    })
    expect(onChanged).toHaveBeenCalled()
  })

  it('shows a rejected save in the reason form', async () => {
    mocks.apiFetchMutate.mockResolvedValue({ ok: false, error: { message: 'The verdict was not saved.' } })
    mount(cause())
    await act(async () => byTest('finding-not-a-problem').click())
    await act(async () => byTest('finding-save-not-a-problem').click())
    expect(byTest('finding-why').textContent).toContain('The verdict was not saved.')
  })

  it('"Make it a bug" files this one cause, chosen by a person', async () => {
    mocks.apiFetchMutate.mockResolvedValue({ ok: true, data: { filed: [{ reportId: 'r1' }], updated: [], skipped: [] } })
    const onChanged = mount(cause())
    await act(async () => byTest('finding-make-bug').click())
    const [path, init] = mocks.apiFetchMutate.mock.calls[0]!
    expect(path).toBe(`/v1/admin/projects/${P}/ux-scorecard/${RUN}/file`)
    expect(JSON.parse(init.body)).toMatchObject({ cap: 1, chosen: true, causes: [{ patternKey: 'ux:hierarchy:shared-feedback-widget' }] })
    expect(onChanged).toHaveBeenCalled()
  })

  it('says why when no bug was made', async () => {
    mocks.apiFetchMutate.mockResolvedValue({ ok: true, data: { filed: [], updated: [], skipped: [{ reason: 'the plan quota of reports this month is used up' }] } })
    const onChanged = mount(cause())
    await act(async () => byTest('finding-make-bug').click())
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('quota')
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('a marked finding says what and when, and can be taken back', async () => {
    const onChanged = mount(cause({ mark: { verdict: 'not_a_problem', reason: 'capture_fault', note: null, at: '2026-12-01T14:30:00Z', reportId: null } }))
    expect(byTest('finding-mark').textContent).toContain('Marked not a problem on 1 Dec (capture fault)')
    expect(host.querySelector('[data-testid="finding-confirm"]')).toBeNull()
    const undo = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!
    await act(async () => undo.click())
    expect(mocks.apiFetchMutate.mock.calls[0]![1].method).toBe('DELETE')
    expect(onChanged).toHaveBeenCalled()
  })
})

describe('the words and the address', () => {
  it('says each verdict plainly', () => {
    expect(markLine({ verdict: 'confirmed', reason: null, note: null, at: '2026-12-01T10:00:00Z', reportId: null })).toBe('Marked a real problem on 1 Dec')
    expect(markLine({ verdict: 'bug', reason: null, note: null, at: '2026-12-01T10:00:00Z', reportId: 'r' })).toBe('Made a bug on 1 Dec')
    expect(markLine({ verdict: 'not_a_problem', reason: 'by_design', note: null, at: '2026-12-01T10:00:00Z', reportId: null })).toBe('Marked not a problem on 1 Dec (it is meant to be like this)')
  })

  it('opens the check, the screen and the finding, and drops the old run and filter', () => {
    const a = findingAddress('https://kensaur.us/mushi-mushi/admin/screens?run=old&causes=many', { check: RUN, screen: '/en/ch-21', finding: 'ux:copy:x' })
    const u = new URL(a)
    expect(u.pathname).toBe('/mushi-mushi/admin/screens')
    expect(Object.fromEntries(u.searchParams)).toEqual({ check: RUN, screen: '/en/ch-21', finding: 'ux:copy:x' })
    expect(new URL(findingAddress('https://x.test/screens?screen=/a', { check: RUN, finding: 'ux:copy:x' })).searchParams.get('screen')).toBeNull()
  })
})

// Owner 2026-12-04: 36 of 47 "Fix these first" bugs had a merged fix and still read "Made a bug" in red.
describe('a bug whose fix shipped', () => {
  const bug = { verdict: 'bug' as const, reason: null, note: null, at: '2026-12-02T01:00:00Z', reportId: 'r1' }
  const checkedAt = '2026-11-21T13:03:57Z'

  it('names the PR and asks for a new check when it shipped after the check', () => {
    expect(markLine({ ...bug, fixed: { pr: 1346, url: 'https://github.com/a/b/pull/1346', at: '2026-12-03T05:00:00Z' } }, checkedAt)).toBe('Fixed in PR #1346 on 3 Dec. Check again to confirm')
    expect(markLine({ ...bug, fixed: { pr: null, url: null, at: null } }, checkedAt)).toBe('Marked fixed. Check again to confirm')
  })

  it('says the fix did not clear it when it shipped before the check that still sees it', () => {
    expect(markLine({ ...bug, fixed: { pr: 1200, url: null, at: '2026-11-20T05:00:00Z' } }, checkedAt)).toBe('Fixed in PR #1200 on 20 Nov, but still seen on this check')
  })

  it('links the PR beside the bug', () => {
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ScreensFindingActions, {
            projectId: P,
            runId: RUN,
            cause: cause({ mark: { ...bug, fixed: { pr: 1346, url: 'https://github.com/a/b/pull/1346', at: '2026-12-03T05:00:00Z' } } }),
            onChanged: vi.fn(),
            checkedAt,
          }),
        ),
      ),
    )
    expect(byTest('finding-fixed').textContent).toBe('Fixed in PR #1346 on 3 Dec. Check again to confirm')
    const pr = [...host.querySelectorAll('a')].find((a) => a.textContent === 'PR #1346')
    expect(pr?.getAttribute('href')).toBe('https://github.com/a/b/pull/1346')
  })

  it('says it short in a list row, with the number only when no link carries it', () => {
    const linked = { ...bug, fixed: { pr: 1346, url: 'https://github.com/a/b/pull/1346', at: '2026-12-03T05:00:00Z' } }
    expect(markLine(linked, checkedAt, true)).toBe('Fix shipped, not checked again')
    expect(markLine({ ...linked, fixed: { ...linked.fixed, url: null, at: '2026-11-20T05:00:00Z' } }, checkedAt, true)).toBe('PR #1346 shipped, but still seen')
    expect(markLine({ ...linked, fixed: { pr: null, url: null, at: '2026-12-03T05:00:00Z' } }, checkedAt, true)).toBe('Marked fixed, not checked again')
  })
})
