/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/repo/RepoCleanup.test.tsx
 * PURPOSE: Repo → Clean up (ADR 0051): the list says why and at which commit,
 *          the race is stated, asking sends only the chosen keys, an owner or
 *          admin approves with the hash shown and runs only after the
 *          confirmation, others cannot decide, each item's result shows.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
const mocks = vi.hoisted(() => ({ usePageData: vi.fn(), apiFetchMutate: vi.fn() }))
vi.mock('../../lib/usePageData', () => ({ usePageData: mocks.usePageData }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.apiFetchMutate }))

import { RepoCleanup } from './RepoCleanup'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

function view(over: Record<string, unknown> = {}) {
  return {
    projectId: P,
    staleDays: 14,
    repos: [
      {
        repo: 'o/web',
        error: null,
        defaultBranch: 'main',
        deleteBranchOnMerge: false,
        canChangeSetting: true,
        settingPending: false,
        branches: [
          { key: 'branch:mushi/fix-1', branch: 'mushi/fix-1', headSha: A, prNumber: 1, prState: 'merged', closedAt: null, reason: 'Pull request #1 was merged on 2026-10-20; the branch still points at its last commit.' },
          { key: 'branch:mushi/fix-2', branch: 'mushi/fix-2', headSha: B, prNumber: 2, prState: 'closed', closedAt: null, reason: 'Pull request #2 was closed without merging.' },
        ],
        prs: [{ key: 'pr:5', prNumber: 5, headSha: A, branch: 'mushi/fix-5', fixAttemptId: 'f5', reportId: 'r5', why: ['superseded'], reason: 'Close #5: a newer fix for the same report is open as #6.', draft: false }],
        kept: [{ key: 'branch:mushi/fix-9', reason: 'It is the head of open pull request #9.' }],
        keptCount: 1,
        gone: 0,
        truncated: false,
      },
    ],
    actions: [],
    restorable: [],
    migrationPending: false,
    canDecide: true,
    canRequest: true,
    limits: { maxItems: 50, perHour: 5, approvalMinutes: 60 },
    raceNote: 'Mushi asks GitHub to delete a branch only if it still points at the commit shown. A push in that second could be lost.',
    ...over,
  }
}

const pending = (status: string, extra: Record<string, unknown> = {}) => ({
  id: '4000000a-0000-4000-8000-000000000000',
  action: 'delete_branches',
  repo: 'o/web',
  itemCount: 1,
  payload: { items: [{ key: 'branch:mushi/fix-1', branch: 'mushi/fix-1', headSha: A }] },
  payloadSha256: 'f'.repeat(64),
  reason: null,
  status,
  requestedBy: 'user:u1',
  requestedAt: '2026-10-27T11:00:00Z',
  expiresAt: status === 'approved' ? '2026-10-27T12:30:00Z' : null,
  executedAt: null,
  result: null,
  error: null,
  ...extra,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.apiFetchMutate.mockReset()
  mocks.apiFetchMutate.mockResolvedValue({ ok: true, data: {} })
  sessionStorage.clear()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(data: unknown) {
  const reload = vi.fn()
  mocks.usePageData.mockReturnValue({ data, loading: false, error: null, reload })
  act(() => root.render(createElement(RepoCleanup, { projectId: P })))
  return { reload }
}

const button = (text: RegExp) => [...host.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement | undefined

describe('RepoCleanup', () => {
  it('shows each item with its reason and commit, the race note and what was kept', () => {
    render(view())
    const text = host.textContent ?? ''
    expect(text).toContain('mushi/fix-1 at aaaaaaa')
    expect(text).toContain('Pull request #1 was merged on 2026-10-20')
    // Behind one "How clean-up works" control (U14): the race note is in its panel, not inline.
    expect(host.querySelectorAll('[data-testid="repo-cleanup-how"] button')).toHaveLength(1)
    expect(text).toContain('Replaced by a newer fix')
    expect(text).toContain('Kept, and why')
    expect(text).toContain('Ask to turn it on')
  })

  it('asks for exactly the chosen branches; nothing runs from that click', async () => {
    render(view({ canDecide: false }))
    const box = [...host.querySelectorAll('input[type="checkbox"]')][0] as HTMLInputElement
    await act(async () => box.click())
    await act(async () => button(/Ask to delete 1 branch/)!.click())
    expect(mocks.apiFetchMutate).toHaveBeenCalledTimes(1)
    const [url, init] = mocks.apiFetchMutate.mock.calls[0]
    expect(url).toBe(`/v1/admin/projects/${P}/repo-cleanup/requests`)
    expect(JSON.parse(init.body)).toEqual({ action: 'delete_branches', repo: 'o/web', keys: ['branch:mushi/fix-1'] })
  })

  it('an owner approves with the hash shown, and runs only after the confirmation', async () => {
    render(view({ actions: [pending('pending_approval')] }))
    await act(async () => button(/Approve this list/)!.click())
    expect(mocks.apiFetchMutate.mock.calls[0][0]).toBe(`/v1/admin/projects/${P}/repo-cleanup/requests/4000000a-0000-4000-8000-000000000000/approve`)
    expect(JSON.parse(mocks.apiFetchMutate.mock.calls[0][1].body)).toEqual({ payloadSha256: 'f'.repeat(64) })

    mocks.apiFetchMutate.mockClear()
    render(view({ actions: [pending('approved')] }))
    await act(async () => button(/^Run now$/)!.click())
    expect(mocks.apiFetchMutate).not.toHaveBeenCalled()
    expect(host.ownerDocument.body.textContent).toContain('checks each item again first')
    const confirm = [...host.ownerDocument.querySelectorAll('button')].filter((b) => b.textContent === 'Run now').pop()!
    await act(async () => confirm.click())
    expect(mocks.apiFetchMutate.mock.calls[0][0]).toMatch(/\/requests\/4000000a-0000-4000-8000-000000000000\/execute$/)
  })

  it('people who are not owners or admins see who decides, not the buttons', () => {
    render(view({ canDecide: false, actions: [pending('pending_approval')] }))
    expect(button(/Approve this list/)).toBeUndefined()
    expect(host.textContent).toContain('An owner or admin of the team decides.')
  })

  it('shows each item’s result after a run', async () => {
    render(view({ actions: [pending('executed', { result: { items: [{ key: 'branch:mushi/fix-1', branch: 'mushi/fix-1', outcome: 'refused', detail: 'It moved to eeeeeee after the list was approved.' }] } })] }))
    await act(async () => button(/Recent clean-ups/)!.click())
    expect(host.textContent).toContain('Refused')
    expect(host.textContent).toContain('It moved to eeeeeee after the list was approved.')
  })

  it('with more candidates than one clean-up takes, ticks nothing until asked, then the first 50', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ key: `branch:b${i}`, branch: `b${i}`, headSha: A, prNumber: i + 1, prState: 'merged', closedAt: null, reason: 'merged' }))
    const v = view({ canDecide: false })
    v.repos[0].branches = many as never
    render(v)
    expect(button(/Ask to delete 0 branches/)?.disabled).toBe(true)
    expect(host.textContent).toContain('At most 50 go in one clean-up.')
    await act(async () => button(/Tick the first 50/)!.click())
    const ask = button(/Ask to delete 50 branches/)
    expect(ask?.disabled).toBe(false)
    await act(async () => ask!.click())
    expect(JSON.parse(mocks.apiFetchMutate.mock.calls[0][1].body).keys).toHaveLength(50)
  })

  // Live walk 2026-12-01: 50 of 188 branches were ticked, including branches of PRs closed minutes before.
  it('never ticks a branch for the person, and says why in one line', () => {
    render(view())
    const boxes = [...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
    expect(boxes.slice(0, 2).map((b) => b.checked)).toEqual([false, false])
    expect(host.querySelector('[data-testid="repo-cleanup-branch-note"]')?.textContent).toMatch(/Nothing is ticked for you/)
  })

  // Live walk 2026-12-01: green PRs were pre-ticked for closing.
  it('never ticks a PR for the person, and shows each PR’s CI', async () => {
    const v = view({ canDecide: false })
    v.repos[0].prs = [
      { key: 'pr:5', prNumber: 5, headSha: A, branch: 'mushi/fix-5', fixAttemptId: 'f5', reportId: 'r5', why: ['stale'], reason: 'Close #5.', draft: false, ci: 'failure', updatedAt: '2026-09-01T00:00:00Z' },
      { key: 'pr:6', prNumber: 6, headSha: B, branch: 'mushi/fix-6', fixAttemptId: 'f6', reportId: 'r6', why: ['superseded'], reason: 'Close #6.', draft: false, ci: 'pending', updatedAt: '2026-10-26T00:00:00Z' },
      // A server that still sends a pick is ignored.
      { key: 'pr:7', prNumber: 7, headSha: B, branch: 'mushi/fix-7', fixAttemptId: 'f7', reportId: 'r7', why: ['hold'], reason: 'Close #7.', draft: false, preselect: true },
    ] as never
    render(v)
    const boxes = [...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
    expect(boxes.slice(2, 5).map((b) => b.checked)).toEqual([false, false, false])
    expect(host.textContent).toContain('CI failing')
    expect(host.textContent).toContain('CI running')
    expect(button(/Ask to close 0 pull requests/)?.disabled).toBe(true)
    await act(async () => boxes[2]!.click())
    expect(button(/Ask to close 1 pull request$/)?.disabled).toBe(false)
  })

  // Live walk 2026-12-01: an auto-refresh re-ticked everything the person had unticked.
  it('keeps the person’s ticks across a refresh', async () => {
    const v = view()
    render(v)
    const pr = () => ([...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[])[2]!
    expect(pr().checked).toBe(false)
    await act(async () => pr().click())
    const branch = () => ([...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[])[1]!
    await act(async () => branch().click())
    // A refresh that times out, then one that answers: a new object with the same items.
    mocks.usePageData.mockReturnValue({ data: v, loading: false, error: 'Request timed out (TIMEOUT)', reload: vi.fn() })
    act(() => root.render(createElement(RepoCleanup, { projectId: P })))
    render(JSON.parse(JSON.stringify(v)))
    expect(pr().checked).toBe(true)
    expect(branch().checked).toBe(true)
  })

  it('a refresh that fails keeps the list on screen', () => {
    mocks.usePageData.mockReturnValue({ data: view(), loading: false, error: 'Request timed out (TIMEOUT)', reload: vi.fn() })
    act(() => root.render(createElement(RepoCleanup, { projectId: P })))
    expect(host.textContent).toContain('mushi/fix-1 at aaaaaaa')
    expect(host.textContent).toContain('Could not refresh just now')
  })

  // Live walk 2026-12-01: the "Run now" confirm closed itself when the list refreshed.
  it('the Run now confirm is a labelled dialog that a refresh does not close', async () => {
    render(view({ actions: [pending('approved')] }))
    await act(async () => button(/^Run now$/)!.click())
    const dialog = () => host.ownerDocument.querySelector('[role="dialog"]')
    expect(dialog()?.getAttribute('aria-modal')).toBe('true')
    expect(dialog()?.getAttribute('aria-label')).toMatch(/now\?$/)
    render(view({ actions: [pending('approved', { requestedAt: '2026-10-27T11:00:01Z' })] }))
    expect(dialog()).not.toBeNull()
  })

  it('reads each repository on its own after the shell, with a progress line', () => {
    const shell = { ...view(), repos: [], repoNames: ['o/web'] }
    mocks.usePageData.mockImplementation((path: string) =>
      path.includes('?shell=1')
        ? { data: shell, loading: false, error: null, reload: vi.fn() }
        : { data: null, loading: true, error: null, reload: vi.fn() },
    )
    act(() => root.render(createElement(RepoCleanup, { projectId: P })))
    expect(mocks.usePageData).toHaveBeenCalledWith(`/v1/admin/projects/${P}/repo-cleanup?repo=o%2Fweb`, expect.objectContaining({ timeoutMs: 90_000 }))
    expect(host.querySelector('[data-testid="repo-cleanup-reading"]')?.textContent).toMatch(/Reading the branches and pull requests from GitHub/)
  })

  it('reads again while a clean-up is running', () => {
    vi.useFakeTimers()
    try {
      const { reload } = render(view({ actions: [pending('executing', { executedAt: new Date().toISOString() })] }))
      // MB-089: every 10 s while a run started in the last 10 minutes is running.
      act(() => { vi.advanceTimersByTime(9_900) })
      expect(reload).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(200) })
      expect(reload).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a missing database update is said plainly', () => {
    render(view({ migrationPending: true }))
    expect(host.textContent).toContain('This server cannot keep a record of clean-ups yet.')
    expect(host.textContent).not.toContain('20261027183000')
  })
})

describe('RepoCleanup batch 4', () => {
  const RUN = '4000000b-0000-4000-8000-000000000000'
  const stored = { items: [{ key: 'branch:mushi/fix-1', branch: 'mushi/fix-1', headSha: A, prNumber: 1, prState: 'merged', reason: 'r' }] }
  const confirmButton = (label: string) => [...host.ownerDocument.querySelectorAll('button')].filter((b) => b.textContent === label).pop()!

  // B3: four presses a round (Ask, Approve this list, Run now, Run now) for an owner.
  it('an owner deletes the ticked branches in one confirm: ask, approve with the hash, run', async () => {
    render(view())
    await act(async () => (host.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).click())
    expect(host.querySelector('[data-testid="repo-cleanup-bar-branches"]')?.textContent).toContain('1 ticked')
    await act(async () => button(/Delete 1 branch now/)!.click())
    expect(mocks.apiFetchMutate).not.toHaveBeenCalled()
    mocks.apiFetchMutate
      .mockResolvedValueOnce({ ok: true, data: { id: RUN, status: 'pending_approval', payloadSha256: 'e'.repeat(64), payload: stored } })
      .mockResolvedValueOnce({ ok: true, data: { expiresAt: '2026-10-27T13:00:00Z' } })
      .mockResolvedValueOnce({ ok: true, data: { ok: true, detail: 'Deleted 1 of 1.', result: { repo: 'o/web', items: [{ key: 'branch:mushi/fix-1', branch: 'mushi/fix-1', outcome: 'done', detail: 'Deleted.' }] } } })
    await act(async () => confirmButton('Delete now').click())
    const calls = mocks.apiFetchMutate.mock.calls.map((c) => c[0])
    expect(calls).toEqual([
      `/v1/admin/projects/${P}/repo-cleanup/requests`,
      `/v1/admin/projects/${P}/repo-cleanup/requests/${RUN}/approve`,
      `/v1/admin/projects/${P}/repo-cleanup/requests/${RUN}/execute`,
    ])
    expect(JSON.parse(mocks.apiFetchMutate.mock.calls[1][1].body)).toEqual({ payloadSha256: 'e'.repeat(64) })
    // W9: the card follows the run at once, not "Approved, not run".
    expect(host.querySelector('[data-testid="repo-cleanup-last-run"]')?.textContent).toContain('Done · 1 deleted')
    expect(host.textContent).not.toContain('Approved, not run')
    expect(host.querySelector('[data-testid="repo-cleanup-bar-branches"]')?.textContent).toContain('Deleted 1 of 1.')
    // The ticks of what was deleted go.
    expect((host.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).checked).toBe(false)

    // The next read brings the branch it can restore: the run's card offers it.
    render(view({ restorable: [{ id: 'i1', action_id: RUN, repo: 'o/web', branch: 'mushi/fix-1', deleted_sha: A, created_at: '2026-10-27T12:00:00Z' }] }))
    expect(button(/^Restore 1 branch$/)).toBeDefined()
  })

  it('approves nothing when the stored list is not the one shown', async () => {
    render(view())
    await act(async () => (host.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).click())
    await act(async () => button(/Delete 1 branch now/)!.click())
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { id: RUN, payloadSha256: 'e'.repeat(64), payload: { items: [{ key: 'branch:mushi/fix-1', headSha: B }] } } })
    await act(async () => confirmButton('Delete now').click())
    expect(mocks.apiFetchMutate).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="repo-cleanup-bar-branches"]')?.textContent).toContain('The list changed on GitHub')
  })

  it('a long run reads "Running…" and starts reading again', async () => {
    vi.useFakeTimers()
    try {
      const { reload } = render(view({ actions: [pending('approved')] }))
      await act(async () => button(/^Run now$/)!.click())
      mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { id: '4000000a-0000-4000-8000-000000000000', status: 'executing' } })
      await act(async () => confirmButton('Run now').click())
      expect(host.querySelector('[data-testid="repo-cleanup-last-run"]')?.textContent).toContain('Running…')
      expect(button(/^Run now$/)).toBeUndefined()
      reload.mockClear()
      act(() => { vi.advanceTimersByTime(10_100) })
      expect(reload).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  // U14: the words did nothing when clicked.
  it('"How clean-up works" opens the explanation', async () => {
    render(view())
    expect(host.querySelector('[data-testid="repo-cleanup-how-panel"]')).toBeNull()
    await act(async () => button(/^How clean-up works$/)!.click())
    expect(host.querySelector('[data-testid="repo-cleanup-how-panel"]')?.textContent).toMatch(/approves that exact list/)
  })

  it('keeps ticks across a browser reload of the tab', async () => {
    render(view())
    await act(async () => (host.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click())
    act(() => root.unmount())
    root = createRoot(host)
    render(view())
    expect((host.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).checked).toBe(true)
  })

  it('ticks the branches closed more than 7 days ago in one press', async () => {
    const v = view()
    v.repos[0].branches[0].closedAt = '2020-01-01T00:00:00Z' as never
    v.repos[0].branches[1].closedAt = new Date().toISOString() as never
    render(v)
    await act(async () => button(/Tick all closed more than 7 days ago \(1\)/)!.click())
    const boxes = [...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
    expect(boxes.slice(0, 2).map((b) => b.checked)).toEqual([true, false])
  })

  it('never says a deleted branch cannot come back (Restore brings it back)', () => {
    render(view())
    expect(host.textContent).not.toContain('cannot undo')
  })

  it('shows a branch whose change shipped in a release PR as shipped', () => {
    const v = view()
    v.repos[0].branches[1] = { ...v.repos[0].branches[1], prState: 'merged', shippedIn: 1217, reason: 'Pull request #2 shipped in #1217 on 2026-11-22; the branch still points at its last commit.' } as never
    render(v)
    expect(host.textContent).toContain('Shipped in #1217')
    expect(host.textContent).not.toContain('closed without merging')
  })
})
