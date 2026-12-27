/**
 * @vitest-environment jsdom
 *
 * Merge popover with the AI review of a cloud agent's PR (ADR 0030):
 * a hold disables the merge until "Merge anyway" is ticked, and then sends
 * override: true; fix-first findings show before merging; a PR with no review
 * says "Not reviewed" and merges as before.
 *
 * ADR 0088: every merge runs the server's gates. A refusal lists each gate;
 * "Merge anyway" (with a reason) is offered only when the server says this
 * person may override; the old confirmPendingReview flag is never sent.
 *
 * R4-2 (2026-12-10): Merge anyway goes through "Verify it's you" before it is sent, and is sent
 * with `personProof: true`.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixReview } from '../../lib/fixReview'

const NOT_REVIEWED: FixReview = {
  state: 'not_reviewed',
  label: 'Not reviewed',
  verdict: null,
  fixesReport: null,
  risk: null,
  findings: [],
  scopeCreep: null,
  removesBehavior: [],
  needsHumanDecision: null,
  summary: null,
  rulesApplied: [],
  reason: null,
  headSha: null,
  diffTruncated: false,
  model: null,
  costUsd: null,
  commentUrl: null,
  reviewedAt: null,
}

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('./FixCiFeedback', () => ({ FixCiFeedback: () => null }))
vi.mock('../../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: vi.fn(async () => ({
    ok: true,
    status: {
      factors: [{ id: 'f1', type: 'webauthn', name: 'Laptop', createdAt: '2026-12-01T00:00:00Z', alertedAt: '2026-12-01T00:00:00Z', confirmedAt: null, counts: true }],
      hasFactor: true,
      canProve: true,
      pending: [],
      windowSeconds: 120,
      alertsSent: 0,
      // A server that offers passkeys (the person here has one).
      passkeys: true,
      agent: false,
    },
  })),
  verifyItsYou: vi.fn(async () => ({ ok: true })),
}))

import { MergeFixPreflight } from './MergeFixPreflight'

const HOLD: FixReview = {
  ...NOT_REVIEWED,
  state: 'hold',
  label: 'AI review: hold',
  verdict: 'hold',
  fixesReport: true,
  risk: 'high',
  findings: [
    { severity: 'blocker', file: 'src/lesson/Resume.tsx', line: 40, issue: 'Deletes the resume-lesson flow.', suggested_fix: 'Keep ResumeBanner.' },
  ],
  removesBehavior: ['Resume where you left off'],
  summary: 'Fixes the crash but removes the resume feature.',
}

const button = (text: string) => {
  const b = Array.from(document.body.querySelectorAll('button')).find((x) => x.textContent?.trim().startsWith(text))
  if (!b) throw new Error(`no button "${text}"`)
  return b as HTMLButtonElement
}

function respond(
  review: FixReview,
  merge: { ok: boolean; error?: { code: string; message: string }; data?: unknown } = { ok: true },
) {
  mocks.apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/timeline')) return { ok: true, data: { review } }
    if (url.endsWith('/merge')) return merge.ok ? { ok: true, data: { reportStatus: 'fixed' } } : { ok: false, error: merge.error, data: merge.data }
    return { ok: true, data: {} }
  })
}

/** Pass "Verify it's you" (R4-2), which Merge anyway opens before anything is sent. */
async function verify() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(mergeBody()).toBeNull()
  await act(async () => button('Verify with your passkey').click())
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

const mergeBody = () => {
  const call = mocks.apiFetch.mock.calls.find(([url]) => String(url).endsWith('/merge'))
  return call ? JSON.parse(String((call[1] as RequestInit).body)) : null
}

describe('MergeFixPreflight — AI review gate', () => {
  let container: HTMLDivElement
  let root: Root
  const onMerged = vi.fn()

  async function open(extra: { prState?: string; agent?: string } = {}) {
    await act(async () =>
      root.render(createElement(MergeFixPreflight, { fixId: 'fix-1', prUrl: 'https://github.com/a/b/pull/1', prNumber: 1, onMerged, ...extra })),
    )
    await act(async () => button('Merge PR in console').click())
  }

  beforeEach(() => {
    mocks.apiFetch.mockReset()
    onMerged.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
  })

  it('a hold shows its findings and blocks the merge until "Merge anyway" is ticked', async () => {
    respond(HOLD)
    await open()
    const text = document.body.textContent ?? ''
    expect(text).toContain('AI review: hold')
    expect(text).toContain('Deletes the resume-lesson flow.')
    expect(text).toContain('Resume where you left off')
    expect(button('Squash merge').disabled).toBe(true)

    const box = document.body.querySelector('input[type="checkbox"]') as HTMLInputElement
    await act(async () => box.click())
    // A reason is required before the override can be sent.
    expect(button('Merge anyway').disabled).toBe(true)
    const reason = document.body.querySelector('input[type="text"], input:not([type])') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(reason, 'Checked the resume flow by hand')
      reason.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('Merge anyway').click())
    await verify()
    expect(mergeBody()).toEqual({ mergeMethod: 'squash', override: true, overrideReason: 'Checked the resume flow by hand', personProof: true })
    expect(onMerged).toHaveBeenCalledWith('fixed')
  })

  it('shows the merge checks for the PR head from the same timeline read', async () => {
    mocks.apiFetch.mockImplementation(async (url: string) =>
      url.endsWith('/timeline')
        ? {
            ok: true,
            data: {
              review: HOLD,
              verification: {
                headSha: 'abc1234def',
                passed: false,
                secondJudge: null,
                gates: [{ id: 'fail_to_pass', status: 'not_set_up', label: 'Test proves the fix', detail: 'Add the workflow.' }],
                autoMerge: { state: 'none', detail: null },
                regressions: [],
              },
            },
          }
        : { ok: true, data: {} },
    )
    await open()
    const checks = document.body.querySelector('[data-testid="fix-gate-checklist"]')!
    expect(checks.textContent).toContain('Not set up')
    expect(checks.textContent).toContain('Test proves the fix')
    expect(mocks.apiFetch.mock.calls.some(([url]) => String(url).endsWith('/verification'))).toBe(false)
  })

  it('a hold on an older commit, or while a re-review runs, still needs the override', async () => {
    respond({ ...HOLD, state: 'stale', stale: true, rerunning: true, label: 'AI review: hold (older commit) · re-review in progress' })
    await open()
    expect(document.body.textContent).toContain('This verdict is about an older commit')
    expect(button('Squash merge').disabled).toBe(true)
    expect(document.body.querySelector('input[type="checkbox"]')).not.toBeNull()
  })

  it('reads a running review again by itself, and says so when no answer comes', async () => {
    vi.useFakeTimers()
    try {
      respond({ ...NOT_REVIEWED, state: 'queued', label: 'AI review: running' })
      await open()
      const line = () => document.body.querySelector('[data-testid="review-running"]')?.textContent
      expect(line()).toContain('Reading the diff')
      const reads = mocks.apiFetch.mock.calls.length
      await act(async () => void vi.advanceTimersByTime(20_000))
      expect(mocks.apiFetch.mock.calls.length).toBeGreaterThan(reads)
      await act(async () => void vi.advanceTimersByTime(15 * 60_000))
      expect(line()).toContain('No answer from the reviewer yet.')
      respond({ ...HOLD, state: 'fix_first', label: 'AI review: fix first', verdict: 'fix_first' })
      await act(async () => void vi.advanceTimersByTime(60_000))
      expect(document.body.textContent).toContain('AI review: fix first')
    } finally {
      vi.useRealTimers()
    }
  })

  it('an unreviewed PR says "Not reviewed" and merges without an override', async () => {
    respond(NOT_REVIEWED)
    await open()
    expect(document.body.textContent).toContain('Not reviewed')
    expect(button('Squash merge').disabled).toBe(false)
    await act(async () => button('Squash merge').click())
    expect(mergeBody()).toEqual({ mergeMethod: 'squash' })
  })

  it('a fix-first review lists its findings and still merges', async () => {
    respond({ ...HOLD, state: 'fix_first', label: 'AI review: fix first', verdict: 'fix_first', findings: [{ ...HOLD.findings[0], severity: 'major' }] })
    await open()
    expect(document.body.textContent).toContain('Major')
    expect(document.body.querySelector('input[type="checkbox"]')).toBeNull()
    expect(button('Squash merge').disabled).toBe(false)
  })

  // Changed for ADR 0088: a click no longer skips a running review (confirmPendingReview is gone);
  // only an owner or admin can merge before it finishes, with a reason.
  it('while the first review runs, says who can merge anyway and never sends confirmPendingReview', async () => {
    respond({ ...NOT_REVIEWED, state: 'queued', label: 'Review in progress' })
    await open()
    expect(document.body.textContent).toContain('The AI review is still running. Wait a few minutes for it; an owner or admin can merge anyway')
    await act(async () => button('Squash merge').click())
    expect(mergeBody()).toEqual({ mergeMethod: 'squash' })
  })

  it('lists the gates the server refused and lets an owner or admin merge anyway with a reason', async () => {
    respond(NOT_REVIEWED, {
      ok: false,
      error: { code: 'REVIEW_MISSING', message: 'No AI review has finished on this pull request.' },
      data: {
        overridable: true,
        gates: [
          { code: 'REVIEW_MISSING', message: 'No AI review has finished on this pull request.', overridable: true },
          { code: 'CI_FAILED', message: 'CI failed on this commit: test.', overridable: true },
        ],
      },
    })
    await open()
    await act(async () => button('Squash merge').click())
    const refusal = document.body.querySelector('[data-testid="merge-gate-refusal"]')!
    expect(refusal.textContent).toContain('No AI review yet')
    expect(refusal.textContent).toContain('CI failed on this commit: test.')
    expect(onMerged).not.toHaveBeenCalled()

    const box = refusal.querySelector('input[type="checkbox"]') as HTMLInputElement
    await act(async () => box.click())
    expect(button('Merge anyway').disabled).toBe(true)
    const reason = refusal.querySelector('input[type="text"], input:not([type])') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(reason, 'CI is flaky; ran it by hand')
      reason.dispatchEvent(new Event('input', { bubbles: true }))
    })
    mocks.apiFetch.mockClear()
    respond(NOT_REVIEWED)
    await act(async () => button('Merge anyway').click())
    await verify()
    expect(mergeBody()).toEqual({ mergeMethod: 'squash', override: true, overrideReason: 'CI is flaky; ran it by hand', personProof: true })
    expect(onMerged).toHaveBeenCalledWith('fixed')
  })

  it('a member sees why and who can merge, with no "Merge anyway"', async () => {
    respond(NOT_REVIEWED, {
      ok: false,
      error: { code: 'CI_FAILED', message: 'CI failed on this commit: test.' },
      data: { overridable: false, gates: [{ code: 'CI_FAILED', message: 'CI failed on this commit: test.', overridable: true }] },
    })
    await open()
    await act(async () => button('Squash merge').click())
    const refusal = document.body.querySelector('[data-testid="merge-gate-refusal"]')!
    expect(refusal.textContent).toContain('Only a project owner or admin can merge past this')
    expect(refusal.querySelector('input[type="checkbox"]')).toBeNull()
  })

  it('re-runs the review on request, and offers no second run while one is going', async () => {
    respond(HOLD)
    await open()
    mocks.apiFetch.mockImplementationOnce(async () => ({ ok: true, data: { review: { ...NOT_REVIEWED, state: 'queued', label: 'Review in progress' } } }))
    await act(async () => button('Re-run review').click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/fixes/fix-1/review', { method: 'POST' })
    expect(document.body.textContent).toContain('Review in progress')
    expect([...document.body.querySelectorAll('button')].some((b) => b.textContent?.includes('Re-run review'))).toBe(false)
  })

  it('calls an open PR "PR", and only a draft "draft PR" (report 9831ade8)', async () => {
    respond(NOT_REVIEWED)
    await open({ prState: 'open', agent: 'mcp' })
    const dialog = document.body.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Merge PR #1')
    expect(dialog.textContent).not.toContain('draft')
    // A fix from the person's own lane: the cloud-agent gate line is not shown.
    expect(document.body.querySelector('[data-testid="fix-gate-local"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="fix-gate-unchecked"]')).toBeNull()
  })

  it('keeps "draft" for a draft PR', async () => {
    respond(NOT_REVIEWED)
    await open({ prState: 'draft', agent: 'cursor_cloud' })
    expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain('Merge draft PR #1')
  })
})

/**
 * ADR 0132: a high-risk change merges only after a person read its diff. The
 * merge button waits until the server says one did; "Open the diff to review"
 * shows the diff in place, and a minute with it open is sent as one view and
 * unlocks the button. No override is offered for it.
 */
describe('MergeFixPreflight — a person reads a high-risk diff first', () => {
  let container: HTMLDivElement
  let root: Root
  let read = false
  const unread = { required: true, read: false, status: 'not_read', via: null, areas: ['sign-in'], reason: 'Open the diff and read it before merging this change: it touches sign-in.' }

  function respondDiff(diffRead: Record<string, unknown> | null) {
    mocks.apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/timeline')) return { ok: true, data: { review: NOT_REVIEWED, diff_read: read && diffRead ? { ...diffRead, read: true, status: 'read', via: 'console', reason: null } : diffRead } }
      if (url.endsWith('/diff')) return { ok: true, data: { files: [{ filename: 'src/auth/session.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new' }], complete: true } }
      if (url.endsWith('/attention') && init?.method === 'POST') {
        if (JSON.parse(String(init.body)).dwellMs >= 60_000) read = true
        return { ok: true, data: { recorded: true } }
      }
      if (url.endsWith('/merge')) return { ok: true, data: { reportStatus: 'fixed' } }
      return { ok: true, data: {} }
    })
  }

  async function open() {
    await act(async () => root.render(createElement(MergeFixPreflight, { fixId: 'fix-1', prUrl: 'https://github.com/a/b/pull/1', prNumber: 1, agent: 'cursor_cloud' })))
    await act(async () => button('Merge PR in console').click())
  }

  it('on a phone "Verify it\'s you" stands over the sheet, and Cancel there gives the sheet back', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('639.98'), media: q, addEventListener: () => {}, removeEventListener: () => {} }))
    read = true
    respondDiff(unread)
    const sheets = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')]
    const inSheet = (box: HTMLElement, text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!
    await act(async () => root.render(createElement(MergeFixPreflight, { fixId: 'fix-1', prUrl: 'https://github.com/a/b/pull/1', prNumber: 1, agent: 'cursor_cloud', atFoot: true })))
    await act(async () => button('Merge').click())
    expect(sheets()).toHaveLength(1)
    await act(async () => inSheet(sheets()[0]!, 'Squash merge →').click())
    // The later one in the page is drawn on top: both have the same layer.
    expect(sheets()).toHaveLength(2)
    expect(sheets()[1]!.textContent).toContain("Verify it's you")
    expect(mocks.apiFetch.mock.calls.filter(([url]) => String(url).endsWith('/merge'))).toHaveLength(0)
    await act(async () => inSheet(sheets()[1]!, 'Cancel').click())
    await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
    expect(sheets()).toHaveLength(1)
    expect(inSheet(sheets()[0]!, 'Squash merge →').disabled).toBe(false)
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    read = false
    mocks.apiFetch.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('keeps the merge button waiting, with one next step and what the change touches', async () => {
    respondDiff(unread)
    await open()
    const gate = document.body.querySelector('[data-testid="diff-read-gate"]')!
    expect(gate.textContent).toContain('Needs you')
    expect(gate.textContent).toContain('Open the diff to review')
    expect(gate.textContent).toContain('It touches sign-in.')
    expect(button('Squash merge').disabled).toBe(true)
    // Nothing offers to merge past it.
    expect(document.body.textContent).not.toContain('Merge anyway')
  })

  it('opens the diff in place; a minute with it open unlocks the merge', async () => {
    vi.useFakeTimers()
    respondDiff(unread)
    await open()
    await act(async () => button('Open the diff to review').click())
    const reader = document.body.querySelector('[data-testid="fix-diff-reader"]')!
    expect(reader.textContent).toContain('src/auth/session.ts')
    // Code starts closed (check:disclosure-defaults); the person opens the file's diff to read it.
    const toggle = reader.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
    expect(toggle.textContent).toContain('Diff · src/auth/session.ts')
    await act(async () => toggle.click())
    expect(reader.textContent).toContain('+new')
    expect(button('Squash merge').disabled).toBe(true)
    await act(async () => {
      vi.advanceTimersByTime(61_000)
    })
    await act(async () => {
      await Promise.resolve()
    })
    const posts = mocks.apiFetch.mock.calls.filter(([url, init]) => String(url).endsWith('/attention') && (init as RequestInit | undefined)?.method === 'POST')
    expect(posts.length).toBeGreaterThanOrEqual(1)
    const body = JSON.parse(String((posts[posts.length - 1]![1] as RequestInit).body))
    expect(Object.keys(body).sort()).toEqual(['dwellMs', 'viewId'])
    expect(button('Squash merge').disabled).toBe(false)
    expect(document.body.querySelector('[data-testid="diff-read-gate"]')!.textContent).toContain('Diff read.')
  })

  it('says a GitHub review counted, and merges', async () => {
    respondDiff({ ...unread, read: true, status: 'read', via: 'github_review', reason: null })
    await open()
    expect(document.body.querySelector('[data-testid="diff-read-gate"]')!.textContent).toContain('Reviewed on GitHub.')
    expect(button('Squash merge').disabled).toBe(false)
  })

  it('shows nothing for a change that needs no read, or when the server could not tell from a stored contract', async () => {
    respondDiff({ required: false, read: false, status: 'not_read', via: null, areas: [], reason: null })
    await open()
    expect(document.body.querySelector('[data-testid="diff-read-gate"]')).toBeNull()
    expect(button('Squash merge').disabled).toBe(false)
  })
})
