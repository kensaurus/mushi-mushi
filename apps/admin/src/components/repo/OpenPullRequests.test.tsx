/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/repo/OpenPullRequests.test.tsx
 * PURPOSE: The Pull requests page's open-PR list: Merge only when every
 *          required check passed, the reason when it cannot, and a merge only
 *          after the in-page confirmation.
 */

import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
const mocks = vi.hoisted(() => ({ usePageData: vi.fn(), apiFetchMutate: vi.fn(), apiFetch: vi.fn() }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null }) }))
vi.mock('../../lib/usePageData', () => ({ usePageData: mocks.usePageData }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.apiFetchMutate, apiFetch: mocks.apiFetch }))
// The reader has its own tests; here it is the button that says "a person read it".
vi.mock('../fixes/FixDiffReader', () => ({
  FixDiffReader: ({ fixId, onRead }: { fixId: string; onRead?: () => void }) =>
    createElement('button', { type: 'button', 'data-testid': 'diff-reader', 'data-fix': fixId, onClick: onRead }, 'the diff'),
}))

import { OpenPullRequests, countCiFailing, countMergeable, openPrMergeBlocker, prCiChip } from './OpenPullRequests'
import { failingTile, repoSentence } from './RepoSnapshotStrip'
import type { RepoStats } from './RepoStatsTypes'

const check = (name: string, conclusion: string | null) => ({
  name,
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  url: null,
  required: true,
})
const pr = (number: number, items: ReturnType<typeof check>[]) => ({
  repo: 'o/web',
  number,
  title: `Release ${number}`,
  url: `https://github.com/o/web/pull/${number}`,
  draft: false,
  author: 'kenji',
  headRef: `release/${number}`,
  baseRef: 'main',
  updatedAt: '2026-10-08T01:00:00Z',
  checks: { required: items.map((i) => i.name), items, passing: true, pending: 0, failing: 0 },
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.apiFetchMutate.mockReset()
  mocks.apiFetch.mockReset()
  mocks.apiFetch.mockResolvedValue({ ok: true, data: { diff_read: null } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(pullRequests: unknown[]) {
  const reload = vi.fn()
  mocks.usePageData.mockReturnValue({ data: { pullRequests, repos: ['o/web'] }, loading: false, error: null, reload })
  act(() => root.render(createElement(OpenPullRequests, { projectId: P })))
  return { reload }
}

const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)

describe('openPrMergeBlocker', () => {
  it('names the failing or pending required check', () => {
    expect(openPrMergeBlocker(pr(1, [check('gate', 'failure')]))).toBe('Required check failing: gate.')
    expect(openPrMergeBlocker(pr(1, [check('gate', null)]))).toBe('Waiting for gate.')
    expect(openPrMergeBlocker(pr(1, [check('gate', 'success')]))).toBeNull()
    // Re-check 2026-12-01 night: draft #1602 had a live Merge button.
    expect(openPrMergeBlocker({ ...pr(1, [check('gate', 'success')]), draft: true })).toBe('Draft: mark it ready on GitHub first.')
  })
})

// Live walk 2026-12-01: 10 of tsumagoi's 28 open fix PRs showed, and a PR with no required checks hid its red CI.
describe('PR list: every PR and its CI', () => {
  it('prCiChip reads every check, required or not', () => {
    const optional = (c: ReturnType<typeof check>) => ({ ...c, required: false })
    expect(prCiChip(pr(1, []).checks).label).toBe('No CI')
    expect(prCiChip({ ...pr(1, []).checks, required: [], items: [optional(check('lint', 'failure'))] }).label).toBe('CI failing')
    expect(prCiChip(pr(1, [check('gate', null)]).checks).label).toBe('CI running')
    expect(prCiChip(pr(1, [check('gate', 'success'), check('e2e', 'skipped')]).checks).label).toBe('CI passing')
  })

  // Live walk 2026-12-01: six "CI failing" chips under a "CI failing 0" tile, one under "Ready to merge".
  it('prCiChip follows the required checks when there are any; a red optional check gets its own quiet chip', () => {
    const optional = (c: ReturnType<typeof check>) => ({ ...c, required: false })
    const mixed = { ...pr(1, [check('gate', 'success')]).checks, items: [check('gate', 'success'), optional(check('lighthouse', 'failure'))] }
    expect(prCiChip(mixed)).toEqual({ label: 'CI passing', tone: 'ok', optionalFailing: true })
    expect(prCiChip(pr(1, [check('gate', 'failure')]).checks)).toMatchObject({ label: 'CI failing', optionalFailing: false })
    expect(countCiFailing([{ checks: mixed }, pr(2, [check('gate', 'failure')]), pr(3, [check('gate', null)])])).toBe(1)
  })

  it('shows an optional failing check beside a passing required check, and reports what the tile counts', () => {
    const optional = (c: ReturnType<typeof check>) => ({ ...c, required: false })
    const onCounts = vi.fn()
    const p = { ...pr(14, [check('gate', 'success')]), checks: { ...pr(14, [check('gate', 'success')]).checks, items: [check('gate', 'success'), optional(check('lint', 'failure'))] } }
    mocks.usePageData.mockReturnValue({ data: { pullRequests: [p, pr(15, [check('gate', 'failure')])], repos: ['o/web'] }, loading: false, error: null, reload: vi.fn() })
    act(() => root.render(createElement(OpenPullRequests, { projectId: P, onCounts })))
    expect(host.textContent).toContain('Optional ✕')
    expect(onCounts).toHaveBeenLastCalledWith({ open: 2, mergeable: 1, ciFailing: 1 })
  })

  // ADR 0131 N4: one number, one source. The tile counts fix PRs (the server's count), like the
  // sentence, the banner and the sidebar; each listed PR shows its own CI chip.
  it('the failing tile counts fix PRs failing CI, from the server', () => {
    expect(failingTile({ ciFailed: 2 })).toMatchObject({ label: 'Fix PRs failing CI', value: 2, to: '/repo?tab=branches&status=ci_failed' })
    expect(failingTile({ ciFailed: 0 }).value).toBe(0)
  })

  it('asks for 30 per repo, shows each row’s CI, and reads more on "Show more"', () => {
    mocks.usePageData.mockReturnValue({ data: { pullRequests: [pr(7, [check('gate', 'failure')])], repos: ['o/web'], hasMore: true }, loading: false, error: null, reload: vi.fn() })
    act(() => root.render(createElement(OpenPullRequests, { projectId: P })))
    expect(mocks.usePageData).toHaveBeenLastCalledWith(`/v1/admin/projects/${P}/pull-requests?limit=30`, undefined)
    expect(host.textContent).toContain('CI failing')
    act(() => button('Show more pull requests')!.click())
    expect(mocks.usePageData).toHaveBeenLastCalledWith(`/v1/admin/projects/${P}/pull-requests?limit=60`, { timeoutMs: 60_000 })
  })
})

describe('OpenPullRequests', () => {
  it('merges only after the confirmation, with the chosen method', async () => {
    const { reload } = render([pr(7, [check('gate', 'success')])])
    // The checks sentence is the drawn step's tooltip (owner 2026-12-15: text walls).
    expect(host.innerHTML).toContain('its required check passed')
    act(() => button('Merge')?.click())
    expect(mocks.apiFetchMutate).not.toHaveBeenCalled()
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { merged: true, alreadyMerged: false } })
    await act(async () => {
      button('Confirm merge')?.click()
      await Promise.resolve()
    })
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith(
      `/v1/admin/projects/${P}/pull-requests/o/web/7/merge`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ method: 'squash' }) }),
    )
    expect(reload).toHaveBeenCalled()
    expect(host.textContent).toContain('Merged')
  })

  it('keeps Merge off while a required check fails', () => {
    render([pr(8, [check('gate', 'failure')])])
    // No disabled Merge that reads as clickable: one word, its sentence in the tooltip (owner, 2026-12-15).
    expect(button('Merge')).toBeUndefined()
    const off = host.querySelector('[data-testid="open-pr-merge-off"]')!
    expect(off.textContent).toBe('Merge off · CI failing')
    expect(off.getAttribute('title')).toBe('Required check failing: gate.')
  })

  // Changed for ADR 0088: confirming no longer skips a running review (confirmPendingReview is gone);
  // the server refuses until it finishes, unless an owner or admin merges anyway with a reason.
  it('a merge while the fix PR\'s first review runs sends no confirmPendingReview', async () => {
    render([{ ...pr(11, [check('gate', 'success')]), review: { state: 'queued', label: 'Review in progress', fixId: null, verdict: null } }])
    act(() => button('Merge')?.click())
    expect(host.textContent).toContain('Its AI review is still running; Mushi Mushi merges once it finishes, or an owner or admin can merge anyway.')
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { merged: true, alreadyMerged: false } })
    await act(async () => {
      button('Confirm merge')?.click()
      await Promise.resolve()
    })
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith(
      `/v1/admin/projects/${P}/pull-requests/o/web/11/merge`,
      expect.objectContaining({ body: JSON.stringify({ method: 'squash' }) }),
    )
  })

  it('says the review is running when ANY linked review is pending, even if the one shown has a verdict', async () => {
    render([{ ...pr(12, [check('gate', 'success')]), review: { state: 'merge', label: 'AI review: merge', fixId: null, verdict: 'merge', pending: true } }])
    act(() => button('Merge')?.click())
    expect(host.textContent).toContain('Its AI review is still running; Mushi Mushi merges once it finishes, or an owner or admin can merge anyway.')
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { merged: true, alreadyMerged: false } })
    await act(async () => {
      button('Confirm merge')?.click()
      await Promise.resolve()
    })
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith(
      `/v1/admin/projects/${P}/pull-requests/o/web/12/merge`,
      expect.objectContaining({ body: JSON.stringify({ method: 'squash' }) }),
    )
  })

  it('lists refused gates and sends an owner\'s or admin\'s "Merge anyway" with the reason (ADR 0088)', async () => {
    render([pr(13, [check('gate', 'success')])])
    act(() => button('Merge')?.click())
    mocks.apiFetchMutate.mockResolvedValueOnce({
      ok: false,
      error: { code: 'REVIEW_MISSING', message: 'No AI review has finished on this pull request.' },
      data: { overridable: true, gates: [{ code: 'REVIEW_MISSING', message: 'No AI review has finished on this pull request.', overridable: true }] },
    })
    await act(async () => {
      button('Confirm merge')?.click()
      await Promise.resolve()
    })
    const refusal = host.querySelector('[data-testid="merge-gate-refusal"]')!
    expect(refusal.textContent).toContain('No AI review yet')
    await act(async () => (refusal.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
    expect(button('Merge anyway')?.disabled).toBe(true)
    const reason = refusal.querySelector('input[type="text"], input:not([type])') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(reason, 'Release PR, reviewed by hand')
      reason.dispatchEvent(new Event('input', { bubbles: true }))
    })
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { merged: true, alreadyMerged: false } })
    await act(async () => {
      button('Merge anyway')?.click()
      await Promise.resolve()
    })
    expect(mocks.apiFetchMutate).toHaveBeenLastCalledWith(
      `/v1/admin/projects/${P}/pull-requests/o/web/13/merge`,
      expect.objectContaining({ body: JSON.stringify({ method: 'squash', override: true, overrideReason: 'Release PR, reviewed by hand' }) }),
    )
    expect(host.textContent).toContain('Merged')
  })

  // ADR 0030: a Mushi Mushi fix PR shows its AI review; a hold blocks Merge here.
  it('shows the review of a fix PR and keeps Merge off for a hold', () => {
    const held = { ...pr(9, [check('gate', 'success')]), review: { state: 'hold', label: 'AI review: hold', fixId: null, verdict: 'hold' } }
    expect(openPrMergeBlocker(held as never)).toBe('The AI review says hold: open the fix to read the findings.')
    render([held, { ...pr(10, [check('gate', 'success')]), review: { state: 'merge', label: 'AI review: merge', fixId: null, verdict: 'merge' } }])
    // As on Sign-offs: "AI: hold", never a bare word beside a button of the same name.
    expect(host.textContent).toContain('AI: hold')
    // What passed is drawn, not written: the line reaches Merge only for the one nothing holds.
    expect(host.textContent).not.toMatch(/AI(?: review)?: merge/)
    const joints = (group: string) => [...host.querySelectorAll(`[data-testid="open-prs-${group}"] [data-joint]`)].map((j) => j.getAttribute('data-joint'))
    expect(joints('mergeable')).toEqual(['done', 'done', 'done'])
    expect(joints('hold')).toEqual(['done', 'done', 'ahead'])
    expect(host.querySelector('[data-testid="open-prs-hold"]')!.textContent).toContain('Waits for a person: the AI review said hold.')
    const mergeIn = (group: string) => [...host.querySelectorAll(`[data-testid="open-prs-${group}"] button`)].find((b) => b.textContent?.trim() === 'Merge') as HTMLButtonElement
    expect(mergeIn('hold')).toBeUndefined()
    expect(host.querySelector('[data-testid="open-prs-hold"] [data-testid="open-pr-merge-off"]')!.textContent).toBe('Merge off · Held by review')
    expect(mergeIn('mergeable').disabled).toBe(false)
  })

  it('is one line a row: the branch, and why Merge is off, open with it (ADR 0147)', () => {
    render([{ ...pr(8, [check('gate', 'failure')]), title: 'fix: cut egress (MUSHI-ec70e4b8-2212-49a6-97a6-00245a252f66)' }])
    const link = host.querySelector('a[href$="/pull/8"]')!
    // The bug's id is noise on the row; the whole title is the link's tooltip.
    expect(link.textContent).toBe('#8 fix: cut egress')
    expect(link.getAttribute('title')).toContain('MUSHI-ec70e4b8')
    expect(host.textContent).not.toContain('release/8')
    act(() => (host.querySelector('[data-testid="list-row-toggle"]') as HTMLButtonElement).click())
    expect(host.textContent).toContain('release/8 → main · kenji')
    expect(host.textContent).toContain('Merge is off. Required check failing: gate.')
  })

  it("GitHub's Details link (#mushi-check-<id>) opens its row, with the whole check", () => {
    const mushiCheck = { id: 'c9', status: 'done', outcome: 'pass', reasons: [], override: null, stale: false, headSha: 'abcdef1', checks: [] }
    window.location.hash = '#mushi-check-c9'
    render([{ ...pr(8, [check('gate', 'success')]), mushiCheck }, pr(9, [check('gate', 'success')])])
    expect(host.querySelector('#mushi-check-c9')).not.toBeNull()
    expect([...host.querySelectorAll('[data-list-row]')].map((r) => r.getAttribute('data-open'))).toEqual(['true', 'false'])
    window.location.hash = ''
  })

  it('reads the list again by itself while a Mushi check runs, and stops when it is done', () => {
    vi.useFakeTimers()
    const mushiCheck = { id: 'c9', status: 'running', outcome: 'not_checked', reasons: [], override: null, stale: false, headSha: 'abcdef1', checks: [] }
    const running = render([{ ...pr(8, [check('gate', 'success')]), mushiCheck }])
    act(() => void vi.advanceTimersByTime(30_000))
    expect(running.reload).toHaveBeenCalledTimes(1)
    const done = render([{ ...pr(8, [check('gate', 'success')]), mushiCheck: { ...mushiCheck, status: 'done', outcome: 'pass' } }])
    act(() => void vi.advanceTimersByTime(60_000))
    expect(done.reload).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('groups PRs by what can be done: mergeable first, then needs a fix, hold, waiting', () => {
    const review = (state: string, verdict: string | null) => ({ state, label: `AI review: ${state}`, fixId: null, verdict })
    render([
      { ...pr(1, [check('gate', 'success')]), review: review('hold', 'hold') },
      { ...pr(2, [check('gate', 'failure')]) },
      { ...pr(3, [check('gate', null)]) },
      { ...pr(4, [check('gate', 'success')]), review: review('merge', 'merge') },
      { ...pr(5, [check('gate', 'success')]), review: review('fix_first', 'fix_first') },
      { ...pr(6, [check('gate', 'success')]), review: review('stale', 'merge') },
      { ...pr(13, [check('gate', 'success')]) },
    ])
    const groups = [...host.querySelectorAll('[data-testid^="open-prs-"]')].map((g) => g.getAttribute('data-testid'))
    expect(groups).toEqual(['open-prs-mergeable', 'open-prs-needs_fix', 'open-prs-hold', 'open-prs-waiting'])
    const numbers = (group: string) => [...host.querySelectorAll(`[data-testid="open-prs-${group}"] a[href*="/pull/"]`)].map((a) => a.getAttribute('href')!.split('/').pop())
    expect(numbers('mergeable')).toEqual(['4', '13'])
    expect(numbers('needs_fix')).toEqual(['2', '5'])
    expect(numbers('hold')).toEqual(['1'])
    // A review of an older commit is not a "merge" yet; CI still running waits too.
    expect(numbers('waiting')).toEqual(['3', '6'])
  })
})

describe('ready-to-merge in the status line', () => {
  const stats = (_over: Partial<RepoStats>) => ({ prOpen: 0, ciPassing: 0, ciFailed: 0, merged: 0 }) as RepoStats & typeof _over
  it('counts only PRs whose required checks passed', () => {
    expect(countMergeable([pr(1, [check('ci', 'success')]), pr(2, [check('ci', 'failure')]), pr(3, [check('ci', null)])])).toBe(1)
  })
  it('leads with "1 PR ready to merge" instead of "No fix PRs open"', () => {
    expect(repoSentence(stats({}), 1)).toBe('1 PR ready to merge.')
    expect(repoSentence(stats({}), 0)).toBe('No fix PRs open.')
    expect(repoSentence({ ...stats({}), prOpen: 2, ciPassing: 2 }, 1)).toBe('1 PR ready to merge; 2 fix PRs open, CI green on 2.')
    expect(repoSentence({ ...stats({}), prOpen: 2, ciPassing: 2 })).toBe('2 fix PRs open, CI green on 2.')
  })
})

// One switch, one place (2026-12-05): Mushi check's setting sits in this card, under its header and above the
// rows whose results it decides; it lived only in All attempts.
describe('the settings slot', () => {
  it('renders under the header, before the pull requests', () => {
    const reload = vi.fn()
    mocks.usePageData.mockReturnValue({ data: { pullRequests: [pr(7, [check('gate', 'success')])], repos: ['o/web'] }, loading: false, error: null, reload })
    act(() => root.render(createElement(OpenPullRequests, { projectId: P, settings: createElement('div', { 'data-testid': 'slot' }, 'Mushi check') })))
    const slot = host.querySelector('[data-testid="slot"]')!
    const heading = [...host.querySelectorAll('h2')].find((h) => h.textContent?.startsWith('Open pull requests'))!
    const firstGroup = host.querySelector('section[data-testid^="open-prs-"]')!
    expect(heading.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(slot.compareDocumentPosition(firstGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// User walk 2026-12-06: the review surface offered only Merge; "Ask for changes" lived in the fix panel only.
describe('Ask for changes beside Merge', () => {
  const FIX = '2000000f-0000-4000-8000-000000000000'
  const fixPr = (number: number, fixId: string | null) => ({
    ...pr(number, [check('gate', 'success')]),
    review: { state: 'merge', label: 'AI review: merge', fixId, verdict: 'merge' },
  })
  function renderRouted(pullRequests: unknown[]) {
    mocks.usePageData.mockReturnValue({ data: { pullRequests, repos: ['o/web'] }, loading: false, error: null, reload: vi.fn() })
    act(() => root.render(createElement(MemoryRouter, null, createElement(OpenPullRequests, { projectId: P }))))
  }

  it('a Mushi Mushi fix PR row offers it next to Merge, and it opens the same dialog', async () => {
    renderRouted([fixPr(21, FIX)])
    const ask = host.querySelector('[data-testid="fix-ask-for-changes"]') as HTMLButtonElement | null
    expect(ask?.textContent).toBe('Ask for changes')
    expect(button('Merge')?.closest('[data-list-row-line]')).toBe(ask!.closest('[data-list-row-line]'))
    await act(async () => ask!.click())
    // This page's data stands in for the ask options: no word that it continues, so nothing closes and nothing is sent.
    expect(document.body.textContent).toContain('Mushi Mushi cannot add changes to pull request #21 yet. It stays open.')
    await act(async () => (document.querySelector('[data-testid="fix-ask-start-over"]') as HTMLButtonElement).click())
    expect(document.body.textContent).toContain('This closes pull request #21 and starts again from the base branch.')
    expect(document.querySelector('[data-testid="fix-ask-for-changes-text"]')).not.toBeNull()
  })

  it('a PR that is not a Mushi Mushi fix, or one just merged here, does not offer it', async () => {
    renderRouted([fixPr(22, null)])
    expect(host.querySelector('[data-testid="fix-ask-for-changes"]')).toBeNull()

    act(() => root.unmount())
    root = createRoot(host)
    mocks.apiFetchMutate.mockResolvedValue({ ok: true, data: { merged: true, alreadyMerged: false } })
    renderRouted([fixPr(23, FIX)])
    expect(host.querySelector('[data-testid="fix-ask-for-changes"]')).not.toBeNull()
    await act(async () => button('Merge')!.click())
    await act(async () => button('Confirm merge')!.click())
    expect(host.textContent).toContain('Merged')
    expect(host.querySelector('[data-testid="fix-ask-for-changes"]')).toBeNull()
  })
})

// The owner pressed Merge on a payments fix, was told to open the diff, and had nothing to press (2026-12-21).
describe('a fix a person must read first (ADR 0132)', () => {
  const FIX = '4000000f-0000-4000-8000-000000000000'
  const fixPr = { ...pr(1765, [check('gate', 'success')]), review: { state: 'completed', label: 'AI review: merge', fixId: FIX, verdict: 'merge' } }
  const unreadView = { required: true, read: false, status: 'not_read', via: null, areas: ['payments'], reason: null }
  const open = async () => {
    mocks.usePageData.mockReturnValue({ data: { pullRequests: [fixPr], repos: ['o/web'] }, loading: false, error: null, reload: vi.fn() })
    act(() => root.render(createElement(MemoryRouter, null, createElement(OpenPullRequests, { projectId: P }))))
    await act(async () => button('Merge')!.click())
  }

  it('asks its question in words, opens the diff right there, and lets the merge go on once it is read', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { diff_read: unreadView } })
    await open()
    expect(host.textContent).toContain('Merge #1765 into main?')
    expect(host.querySelector('[data-testid="open-pr-diff-read"]')?.textContent).toContain('It touches payments.')
    expect(button('Confirm merge')!.disabled).toBe(true)
    act(() => button('Open the diff to review')!.click())
    const reader = host.querySelector<HTMLButtonElement>('[data-testid="diff-reader"]')!
    expect(reader.dataset.fix).toBe(FIX)
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { diff_read: { ...unreadView, read: true, status: 'read', via: 'console' } } })
    await act(async () => reader.click())
    expect(host.querySelector('[data-testid="open-pr-diff-read"]')).toBeNull()
    expect(button('Confirm merge')!.disabled).toBe(false)
    expect(mocks.apiFetchMutate).not.toHaveBeenCalled()
  })

  it('a refusal for an unread diff brings the button too, when the list did not know before', async () => {
    mocks.apiFetchMutate.mockResolvedValue({
      ok: false,
      error: { code: 'MERGE_REFUSED', message: 'Not merged.' },
      data: { overridable: false, gates: [{ code: 'DIFF_NOT_READ', message: 'Open the diff and read it before merging this change: it touches payments.', overridable: false }] },
    })
    await open()
    expect(button('Open the diff to review')).toBeUndefined()
    await act(async () => button('Confirm merge')!.click())
    expect(host.querySelector('[data-testid="merge-gate-refusal"]')).not.toBeNull()
    expect(button('Open the diff to review')).toBeDefined()
  })
})
