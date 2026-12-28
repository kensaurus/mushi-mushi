/**
 * @vitest-environment jsdom
 *
 * The bug page's one-line header (ADR 0075 §4): the server's state chip, its
 * line and ONE main button. Regression for the live page of 2026-11-30 that
 * read "Failed at Fix", "Not started" and "CI NOT STARTED" at once.
 */

import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('../pipeline/SendToWorkerButton', () => ({
  SendToWorkerButton: ({ 'data-testid': id }: { 'data-testid'?: string }) => createElement('button', { 'data-testid': id }, 'Send to my worker'),
  useSendToWorker: () => ({ lanes: [{ id: 'l1', name: 'glot' }], ids: ['r1'], busy: false, send: vi.fn() }),
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { BugStateBar } from './BugStateBar'
import { apiFetch } from '../../lib/supabase'
import type { BugState } from '../../lib/bugState'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const FAILED: BugState = {
  state: 'fix_failed',
  label: 'Fix failed',
  line: 'The last fix attempt failed before it opened a pull request. The details are below.',
  action: { kind: 'retry', label: 'Try again' },
  fix_offered: true,
}

const onCopyPrompt = vi.fn()

function render(bugState: BugState, extra: Partial<Parameters<typeof BugStateBar>[0]> = {}) {
  const onDispatch = vi.fn()
  onCopyPrompt.mockReset()
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(BugStateBar, { bugState, onDispatch, onCopyPrompt, dispatchBusy: false, githubConnected: true, ...extra }),
      ),
    )
  })
  return onDispatch
}

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`)
const buttons = () => container.querySelectorAll('a, button')

describe('BugStateBar', () => {
  it('a failed fix with no CI shows one state, one line and one Try again', () => {
    const onDispatch = render(FAILED)
    expect(q('bug-state-chip')?.textContent).toBe('Fix failed')
    expect(q('bug-state-line')?.textContent).toBe(FAILED.line)
    expect(container.textContent).not.toMatch(/not started|CI/i)
    // One main button, plus the quiet way to the full output (ADR 0131 N3/N4).
    expect(buttons()).toHaveLength(2)
    expect(q('bug-state-see-details')?.textContent).toBe('See the details')
    const btn = q('bug-state-action') as HTMLButtonElement
    expect(btn.textContent).toBe('Retry')
    act(() => btn.click())
    expect(onDispatch).toHaveBeenCalledTimes(1)
  })

  it('Try again is disabled, with the reason, while the dispatch gate refuses', () => {
    render(FAILED, { dispatchBlockedReason: 'A fix PR is still open.' })
    const btn = q('bug-state-action') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    expect(btn.title).toBe('A fix PR is still open.')
  })

  const DIAGNOSED: BugState = {
    state: 'diagnosed',
    label: 'Diagnosed',
    line: 'Mushi Mushi found the likely cause. Copy the fix prompt into your editor, or send it to a coding agent below.',
    action: { kind: 'fix', label: 'Copy the fix prompt' },
    fix_offered: true,
  }

  it('stands Fix it beside the prompt on a wide screen, and leaves it out where no fix can start', () => {
    const onDispatch = render(DIAGNOSED, { fixOffered: true })
    expect(q('bug-state-action')!.getAttribute('data-button-strength')).toBe('main')
    expect(q('bug-state-fix-it')!.getAttribute('data-button-strength')).not.toBe('main')
    act(() => (q('bug-state-fix-it') as HTMLButtonElement).click())
    expect(onDispatch).toHaveBeenCalledTimes(1)
    for (const no of [{ fixOffered: false }, { githubConnected: false }, { dispatchBlockedReason: 'A fix is running.' }, { hasCodeLocation: false }, { fixGate: 'viewer' as const }]) {
      render(DIAGNOSED, { fixOffered: true, ...no })
      expect(q('bug-state-fix-it'), JSON.stringify(no)).toBeNull()
    }
  })

  it('Diagnosed copies the fix prompt; dispatch is never the main button (ADR 0069, 0075 §5)', () => {
    const onDispatch = render(DIAGNOSED)
    const btn = q('bug-state-action') as HTMLButtonElement
    expect(btn.textContent).toBe('Copy the fix prompt')
    act(() => btn.click())
    expect(onCopyPrompt).toHaveBeenCalledTimes(1)
    expect(onDispatch).not.toHaveBeenCalled()
  })

  it('never says that a fix can go while the cause has low confidence, and keeps what follows', () => {
    render(DIAGNOSED, { unsure: true })
    expect(q('bug-state-line')?.textContent).toBe('This is the likely cause. Check it before you start a fix.')
    render({ ...DIAGNOSED, line: `${DIAGNOSED.line} No fix was drafted: the budget is used up.` }, { unsure: true })
    expect(q('bug-state-line')?.textContent).toBe('This is the likely cause. Check it before you start a fix. No fix was drafted: the budget is used up.')
    render({ ...DIAGNOSED, line: 'This bug came back after a fix. Copy the fix prompt.' }, { unsure: true })
    expect(q('bug-state-line')?.textContent).toBe('This bug came back after a fix. Copy the fix prompt.')
  })

  it('with no stack trace or file, Diagnosed points at the evidence instead of the prompt', () => {
    render(DIAGNOSED, { hasCodeLocation: false })
    expect(q('bug-state-action')?.textContent).toBe('Check the evidence')
    expect(q('bug-state-line')?.textContent).toMatch(/Nothing here names a file/)
    act(() => (q('bug-state-action') as HTMLButtonElement).click())
    expect(onCopyPrompt).not.toHaveBeenCalled()
  })

  // Newcomer test, 2026-12-28: the text said "close it" and the only Close shut the panel.
  it('names Dismiss in the line where the button stands beside it, and promises nothing where it does not', async () => {
    const onDone = vi.fn()
    const onDecided = vi.fn(() => false)
    const decide = { reportId: 'r1', projectId: 'p1', onDone, source: 'sentry' }
    render(DIAGNOSED, { hasCodeLocation: false, decide, onDecided })
    expect(q('bug-state-line')?.textContent).toMatch(/If it is a setting or an outage, dismiss it\.$/)
    expect(q('bug-state-dismiss')!.textContent).toBe('Dismiss')
    expect([...container.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)).toEqual(['Check the evidence'])
    act(() => (q('bug-state-dismiss') as HTMLButtonElement).click())
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Dismiss this report?')
    act(() => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === 'Cancel')!.click())
    for (const no of [{ fixGate: 'viewer' as const }, { fixGate: 'loading' as const }, { decide: undefined }]) {
      render(DIAGNOSED, { hasCodeLocation: false, decide, ...no })
      expect(q('bug-state-dismiss'), JSON.stringify(no)).toBeNull()
      expect(q('bug-state-line')?.textContent).toMatch(/Nothing here names a file/)
      expect(q('bug-state-line')?.textContent).not.toMatch(/dismiss|close/i)
    }
    // Where an agent has something to change, closing stays in the triage row.
    render(DIAGNOSED, { decide })
    expect(q('bug-state-dismiss')).toBeNull()
  })

  it('has one way to close a bug with nothing to change, also when its pull request closed', () => {
    render({ ...DIAGNOSED, line: 'PR #9 was closed without merging. Copy the prompt, or close the bug.', close_offered: true }, { hasCodeLocation: false, decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn() } })
    expect(q('bug-state-dismiss')).not.toBeNull()
    expect(q('bug-state-close-without-proof')).toBeNull()
  })

  it('with no stack trace, a closed PR still says so: the server line is never replaced (live bug page 2026-12-01)', () => {
    render(
      { state: 'diagnosed', label: 'Diagnosed', line: 'PR #1613 was closed without merging. Copy the fix prompt to try again, or close the bug.', action: { kind: 'fix', label: 'Copy the fix prompt' }, fix_offered: true },
      { hasCodeLocation: false },
    )
    const line = q('bug-state-line')?.textContent ?? ''
    expect(line).toMatch(/^PR #1613 was closed without merging\. /)
    expect(line).toMatch(/Nothing here names a file/)
    expect(line).not.toMatch(/Copy the fix prompt/)
  })

  it('a jump whose section is missing lands on the evidence fold', () => {
    const fold = document.createElement('details')
    fold.id = 'report-why-fold'
    fold.scrollIntoView = vi.fn()
    document.body.appendChild(fold)
    render({ state: 'needs_you', label: 'Needs you', line: 'x', action: { kind: 'triage', label: 'Read the notes' }, fix_offered: true })
    act(() => (q('bug-state-action') as HTMLButtonElement).click())
    expect(fold.open).toBe(true)
    expect(fold.scrollIntoView).toHaveBeenCalled()
    fold.remove()
  })

  it('Ready to review links to the PR, or jumps to the review bar when the page has one', () => {
    const ready: BugState = {
      state: 'ready_to_review',
      label: 'Ready to review',
      line: 'A fix is ready in PR #12.',
      action: { kind: 'review_pr', label: 'Review PR #12', url: 'https://github.com/o/r/pull/12' },
      fix_offered: true,
    }
    render(ready)
    expect((q('bug-state-action') as HTMLAnchorElement).getAttribute('href')).toBe('https://github.com/o/r/pull/12')
    render(ready, { hasFixActions: true })
    expect(q('bug-state-action')?.tagName).toBe('BUTTON')
  })

  it('a refused key links to the key settings', () => {
    render({
      state: 'needs_you',
      label: 'Needs you',
      line: 'The Anthropic key was refused.',
      action: { kind: 'connect_key', label: 'Fix the Anthropic key', provider: 'anthropic' },
      fix_offered: true,
    })
    expect((q('bug-state-action') as HTMLAnchorElement).getAttribute('href')).toBe('/settings?tab=byok')
  })

  it('a machine guess offers Promote to bug, never Fix or a dispatch (ADR 0075 §7)', () => {
    const onPromote = vi.fn()
    const onDispatch = render(
      {
        state: 'new',
        label: 'New',
        line: 'No person reported this. Mushi Mushi guessed it on its own. Promote it to a bug if it is real, or dismiss it.',
        action: { kind: 'promote', label: 'Promote to bug' },
        fix_offered: false,
      },
      { onPromote },
    )
    expect(buttons()).toHaveLength(1)
    const btn = q('bug-state-action') as HTMLButtonElement
    expect(btn.textContent).toBe('Promote to bug')
    act(() => btn.click())
    expect(onPromote).toHaveBeenCalledTimes(1)
    expect(onDispatch).not.toHaveBeenCalled()
    expect(onCopyPrompt).not.toHaveBeenCalled()
  })

  // Live test run 3 (2026-12-07): an agent's answer to "Ask for changes" is longer than the line. The line
  // ends at a sentence; the whole answer opens on request, closed at first.
  it("an agent's long answer: the short line, and the whole answer one click away", () => {
    const answer = 'The changes a person asked for were not made. The agent changed nothing. It said: A keyboard user can reach the group.\n\nThe Download button does not say why it is disabled. The pull request is still open.'
    render({
      state: 'needs_you',
      label: 'Needs you',
      line: 'The changes a person asked for were not made. The agent changed nothing. It said: A keyboard user can reach the group.…',
      action: { kind: 'review_pr', label: 'Open PR #1421', url: 'https://github.com/o/r/pull/1421' },
      fix_offered: true,
      answer,
    })
    expect(q('bug-state-answer')).toBeNull()
    const toggle = q('bug-state-answer-toggle') as HTMLButtonElement
    expect(toggle.textContent).toBe("Read the agent's whole answer")
    act(() => toggle.click())
    expect(q('bug-state-answer')?.textContent).toBe(answer)
    expect(toggle.textContent).toBe('Hide the answer')
  })

  // R11 (2026-12-07): the batch merged without this fix's lines; the button opens the bug page's
  // "Shipped in PR #" form (ReportShippedIn, id report-shipped-in).
  it('a merged batch without the fix asks a person, and the button jumps to the Shipped in form', () => {
    const target = document.createElement('div')
    target.id = 'report-shipped-in'
    target.scrollIntoView = vi.fn()
    document.body.appendChild(target)
    render({
      state: 'needs_you',
      label: 'Needs you',
      line: "PR #1698 merged, but Mushi can't find the lines of PR #1692 in it. Did #1698 ship this fix? Say so, close the bug, or try the fix again.",
      action: { kind: 'link_shipped', label: 'Say if #1698 shipped it' },
      fix_offered: true,
    })
    const btn = q('bug-state-action') as HTMLButtonElement
    expect(btn?.textContent).toBe('Say if #1698 shipped it')
    act(() => btn.click())
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1)
    target.remove()
  })

  it('a done bug has no button', () => {
    render({ state: 'live', label: 'Live', line: 'The fix in PR #7 is merged and running in production.', action: { kind: 'none', label: '' }, fix_offered: false })
    expect(q('bug-state-chip')?.textContent).toBe('Live')
    expect(buttons()).toHaveLength(0)
  })

  // North Star R3/G2 (the owner's spec 2026-12-14): one status, one sentence, not a chip beside the PR's own state.
  it('says the state and what happened to the fix PR in one sentence', () => {
    const diagnosed: BugState = {
      state: 'diagnosed',
      label: 'Diagnosed',
      line: 'PR #1442 was closed without merging. Copy the fix prompt, or close the bug.',
      action: { kind: 'fix', label: 'Copy fix prompt' },
      fix_offered: true,
    }
    render(diagnosed, { prClause: 'fix PR #1442 closed, not merged' })
    expect(q('bug-state-chip')?.textContent).toBe('Diagnosed · fix PR #1442 closed, not merged')
    // The line does not say the same PR fact again; its advice stays.
    expect(q('bug-state-line')?.textContent).toBe('Copy the fix prompt, or close the bug.')
    // Still one status display: the chip is the only state on the bar.
    expect(container.querySelectorAll('[data-badge]')).toHaveLength(1)
    expect(comprehensionProblems(container)).toEqual([])
    // While this page drafts a new fix, the older PR is not the bug's state.
    render(diagnosed, { prClause: 'fix PR #1442 closed, not merged', dispatchBusy: true })
    expect(q('bug-state-chip')?.textContent).toBe('Drafting')
    // A line about another PR, or with no clause on the chip, is kept whole.
    render(diagnosed, { prClause: 'fix PR #14 open' })
    expect(q('bug-state-line')?.textContent).toBe(diagnosed.line)
    render(diagnosed)
    expect(q('bug-state-line')?.textContent).toBe(diagnosed.line)
    // With no code location, the chip carries the PR fact and the line gives the reason.
    render(diagnosed, { prClause: 'fix PR #1442 closed, not merged', hasCodeLocation: false })
    expect(q('bug-state-line')?.textContent).not.toContain('#1442')
    expect(q('bug-state-line')?.textContent).toContain('Nothing here names a file')
  })

  // Text walls round 3 (live walk 2026-12-15): "Live since 5 Dec · fix PR #28 closed, folded into #30
  // (merged)" sat beside "The fix shipped in PR #30 and is running in production. Not confirmed yet."
  it('drops the line\'s PR sentence when the chip names that PR as the batch it was folded into', () => {
    const live: BugState = {
      state: 'live',
      label: 'Live',
      line: 'The fix shipped in PR #30 and is running in production. Not confirmed yet.',
      action: { kind: 'none', label: '' },
      fix_offered: false,
    }
    render(live, { prClause: 'fix PR #28 closed, folded into #30 (merged)' })
    expect(q('bug-state-line')?.textContent).toBe('Not confirmed yet.')
  })

  it("this page's own running dispatch reads Drafting, with no button", () => {
    render(FAILED, { dispatchBusy: true })
    expect(q('bug-state-chip')?.textContent).toBe('Drafting')
    expect(buttons()).toHaveLength(0)
  })

  // Re-check 2026-12-01 (R19): "Your decision" had only "Read the notes"; the Queue row had the decision.
  // Owner 2026-12-06 (button hierarchy): the Queue row's decision is one recommended action and ⋯.
  it('"Your decision" shows one recommended action, the rest in ⋯, and quotes the agent', () => {
    const decision: BugState = {
      state: 'needs_you',
      label: 'Your decision',
      line: 'The coding agent says this is already fixed. Check it, then close the bug.',
      action: { kind: 'triage', label: 'Read the notes' },
      fix_offered: true,
      agent_verdict: 'already_fixed',
      agent_reason: 'The guard in save.ts already handles an empty list.',
    }
    render(decision, { decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn() } })
    expect(q('bug-state-action')).toBeNull()
    expect(container.textContent).not.toContain('Read the notes')
    expect(q('fixes-queue-decide-fixed')?.textContent).toBe('It is fixed: close')
    act(() => (q('fixes-queue-more') as HTMLButtonElement).click())
    expect(q('fixes-queue-decide-dismissed')?.textContent).toBe('Not a code bug')
    expect(q('fixes-queue-decide-worker')?.textContent).toBe('Send to my worker')
    expect(q('bug-state-agent-reason')?.textContent).toContain('The guard in save.ts already handles an empty list.')
  })

  it("a security finding's verdict menu offers Accept the risk, as the page menu does", () => {
    const decision: BugState = {
      state: 'needs_you',
      label: 'Your decision',
      line: 'The coding agent says there is nothing to upgrade to yet.',
      action: { kind: 'triage', label: 'Read the notes' },
      fix_offered: true,
      agent_verdict: 'needs_human',
      agent_reason: 'No patched version exists.',
    }
    render(decision, { decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn(), source: 'security_advisory' } })
    act(() => (q('fixes-queue-more') as HTMLButtonElement).click())
    expect(q('fixes-queue-decide-accepted_risk')?.textContent).toBe('Accept the risk')
  })

  it('leads with the close the Fixes list leads with, and says why: Sentry is quiet since', () => {
    const quiet: BugState = {
      state: 'needs_you',
      label: 'Your decision',
      line: 'The coding agent stopped.',
      action: { kind: 'triage', label: 'Read the notes' },
      fix_offered: true,
      agent_verdict: 'needs_human',
      sentry_quiet: { state: 'archived', since: '2026-12-04T10:25:57Z' },
    }
    render(quiet, { decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn() } })
    expect(container.querySelector('[data-action-row] button')?.textContent).toMatch(/^Close: not seen since \d+ Dec( 2026)?$/)
    expect(q('bug-state-sentry-quiet')?.textContent).toMatch(/^Archived in Sentry on .+, and not seen there since\.$/)
  })

  it('does not quote the reason twice when the line already quotes it', () => {
    const quoted: BugState = {
      state: 'needs_you',
      label: 'Your decision',
      line: 'The coding agent needs your decision: "Pick the colour first."',
      action: { kind: 'triage', label: 'Read the notes' },
      fix_offered: true,
      agent_verdict: 'needs_human',
      agent_reason: 'Pick the colour first.',
    }
    render(quoted, { decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn() } })
    expect(q('bug-state-agent-reason')).toBeNull()
    act(() => (q('fixes-queue-more') as HTMLButtonElement).click())
    expect(q('fixes-queue-decide-dismissed')).not.toBeNull()
  })

  // Re-check 2026-12-01 (R18): a closed bug offered "Fix it with your coding agent" and "Dispatch anyway".
  it('a closed bug offers Reopen, after a confirm', () => {
    const onReopen = vi.fn()
    const closed: BugState = { state: 'closed', label: 'Closed', line: 'Dismissed. Nothing more to do here.', action: { kind: 'none', label: '' }, fix_offered: false }
    render(closed, { onReopen })
    expect(buttons()).toHaveLength(1)
    act(() => (q('bug-state-reopen') as HTMLButtonElement).click())
    expect(onReopen).not.toHaveBeenCalled()
    const confirm = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Reopen' && b !== q('bug-state-reopen'))!
    act(() => confirm.click())
    expect(onReopen).toHaveBeenCalledTimes(1)
    expect(onReopen).toHaveBeenCalledWith(undefined)
  })

  // user-walk 2026-12-06: the reason for reopening had to go in a separate triage note.
  it('Reopen takes an optional reason, sent with the reopen', () => {
    const onReopen = vi.fn()
    const closed: BugState = { state: 'closed', label: 'Closed', line: 'Fixed.', action: { kind: 'none', label: '' }, fix_offered: false }
    render(closed, { onReopen })
    act(() => (q('bug-state-reopen') as HTMLButtonElement).click())
    const box = document.body.querySelector('[data-testid="bug-state-reopen-reason"]') as HTMLTextAreaElement
    expect(box).not.toBeNull()
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '  Closed by a batch that did not list it  ')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const confirm = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Reopen' && b !== q('bug-state-reopen'))!
    act(() => confirm.click())
    expect(onReopen).toHaveBeenCalledWith('Closed by a batch that did not list it')
  })

  // P-SBC2 (live walk 2026-12-04): the line said "or close the bug" with no button beside it.
  // Review r4 P2-10b: closing a bug whose fix never merged, with no evidence, is the quiet "Close without
  // proof" and closes it as not reproduced (dismissed: N3's closed without a fix), never as fixed.
  it('a PR closed without merging offers a quiet Close without proof, closing it as not reproduced', async () => {
    const closedPr: BugState = {
      state: 'diagnosed',
      label: 'Diagnosed',
      line: 'PR #9 was closed without merging. Copy the fix prompt to try again, or close the bug.',
      action: { kind: 'fix', label: 'Copy the fix prompt' },
      fix_offered: true,
      close_offered: true,
    }
    const onDone = vi.fn()
    render(closedPr, { decide: { reportId: 'r1', projectId: 'p1', onDone } })
    expect(q('bug-state-action')?.textContent).toBe('Copy the fix prompt')
    expect(q('bug-state-close-without-proof')?.textContent).toBe('Close without proof')
    act(() => (q('bug-state-close-without-proof') as HTMLButtonElement).click())
    expect(document.body.querySelector('[data-testid="fixed-how"]')).toBeNull()
    const confirm = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Close it')!
    await act(async () => confirm.click())
    const call = vi.mocked(apiFetch).mock.calls.find((c) => c[0] === '/v1/admin/reports/r1')
    expect(call).toBeDefined()
    expect(JSON.parse(String((call![1] as RequestInit).body))).toMatchObject({ status: 'dismissed' })
  })

  it('a merge without this fix says why, and offers to close it as fixed with the evidence', async () => {
    const why = '#71 merged, but its text says this fix is not in it. The report stays open.'
    const onDone = vi.fn()
    render(FAILED, { notInMerge: why, decide: { reportId: 'r1', projectId: 'p1', onDone } })
    expect(q('bug-state-not-in-merge')?.textContent).toContain(why)
    expect(q('bug-state-close-as-fixed')?.textContent).toBe('It is fixed: close')
    act(() => (q('bug-state-close-as-fixed') as HTMLButtonElement).click())
    expect(document.body.querySelector('[data-testid="fixed-how"]')).not.toBeNull()
    const confirm = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Close as fixed')!
    await act(async () => confirm.click())
    const call = vi.mocked(apiFetch).mock.calls.find((c) => c[0] === '/v1/admin/reports/r1' && String((c[1] as RequestInit).body).includes('"fixed"'))
    expect(call).toBeDefined()
    expect(onDone).toHaveBeenCalled()
  })

  it('a batch that merged without the lines of this fix offers the same close, from the state the server sends', async () => {
    const shared = (f: string) => import(/* @vite-ignore */ pathToFileURL(resolve(__dirname, '../../../../../packages/server/supabase/functions/_shared', f)).href)
    const [{ deriveBugState }, { deriveReportFixTruth }] = await Promise.all([shared('bug-state.ts'), shared('fix-report-truth.ts')])
    const report = { id: 'r1', status: 'fixing', source: 'widget', confidence: 0.9, diagnosed: true, folded_into_pr: 1698, folded_into_merged: true }
    const attempts = [{ id: 'a1', report_id: 'r1', status: 'completed', created_at: '2026-12-03T00:00:00Z', pr_url: 'https://github.com/o/r/pull/1692', pr_number: 1692, pr_state: 'closed' }]
    const state = deriveBugState({ report, truth: deriveReportFixTruth({ reportId: 'r1', report, attempts }), attempts }) as BugState
    render(state, { decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn() } })
    expect(q('bug-state-line')?.textContent).toContain("can't find the lines of PR #1692 in it")
    expect(q('bug-state-action')?.textContent).toBe('Say if #1698 shipped it')
    act(() => (q('bug-state-close-as-fixed') as HTMLButtonElement).click())
    expect(document.body.querySelector('[data-testid="fixed-how"]')).not.toBeNull()
  })

  it('says nothing about a merge when there was none, or while a new fix is being written', () => {
    render(FAILED, { decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn() } })
    expect(q('bug-state-not-in-merge')).toBeNull()
    render(FAILED, { notInMerge: '#71 merged, but it was taken back out.', dispatchBusy: true, decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn() } })
    expect(q('bug-state-not-in-merge')).toBeNull()
  })

  it('no Close without proof when the server does not offer it', () => {
    render(FAILED, { decide: { reportId: 'r1', projectId: 'p1', onDone: vi.fn() } })
    expect(q('bug-state-close-without-proof')).toBeNull()
  })
})

// ADR 0131 N3/N4, live walk 2026-12-08 (yen-yen 2c2c9046): "The details are below." pointed at a
// closed disclosure, and Try again led while the repo's own check refused every fix.
describe('BugStateBar: a failed fix says why and where', () => {
  it('"See the details" opens the closed Details with the full output', () => {
    const details = document.createElement('details')
    details.id = 'report-next-step'
    details.scrollIntoView = vi.fn()
    document.body.appendChild(details)
    render({ ...FAILED, line: "Your repo's own push check (knip-all) stopped this fix before it opened a pull request." })
    act(() => (q('bug-state-see-details') as HTMLButtonElement).click())
    expect(details.open).toBe(true)
    expect(details.scrollIntoView).toHaveBeenCalled()
    details.remove()
  })

  it('a repo check that blocks every fix leads with the check and keeps Try again second', () => {
    // The console leaves the year out only for a day in this year.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T09:00:00Z') })
    onTestFinished(() => { vi.useRealTimers() })
    const blocked: BugState = {
      ...FAILED,
      line: "Your repo's own push check (knip-all) stopped this fix, and the fixes of 6 other bugs. Trying again stops the same way until that check passes in your repo: fix it there first.",
      action: { kind: 'triage', label: 'See the failing check' },
      repo_check: { checks: ['knip-all'], others: 6, since: '2026-11-30T12:00:00Z' },
    }
    const onDispatch = render(blocked)
    expect(q('bug-state-action')?.textContent).toBe('See the failing check')
    const retry = q('bug-state-retry-secondary') as HTMLButtonElement
    expect(retry.textContent).toBe('Retry')
    act(() => retry.click())
    expect(onDispatch).toHaveBeenCalledTimes(1)
    expect(q('bug-state-repo-check-since')?.textContent).toMatch(/^Stopping fixes since 30 Nov or earlier/)
    // The main button already opens the details: no second link to them.
    expect(q('bug-state-see-details')).toBeNull()
    // One filled button in the bar (ADR 0130 §7): Try again keeps the red Fix kind, tinted, not filled.
    expect(container.querySelectorAll('[data-button-strength="main"]').length).toBe(1)
    expect(retry.getAttribute('data-button-kind')).toBe('fix')
    expect(retry.getAttribute('data-button-strength')).toBe('second')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('a state that is not a failed fix gets neither extra', () => {
    render({ state: 'diagnosed', label: 'Diagnosed', line: 'x', action: { kind: 'fix', label: 'Copy fix prompt' }, fix_offered: true })
    expect(q('bug-state-see-details')).toBeNull()
    expect(q('bug-state-retry-secondary')).toBeNull()
  })
})

describe('BugStateBar retry for a viewer (lead, 2026-12-18)', () => {
  it('an owner or a member gets Try again; a viewer the line; nothing while the role loads', () => {
    render(FAILED, { fixGate: 'can' })
    expect(q('bug-state-action')?.textContent).toBe('Retry')
    render(FAILED, { fixGate: 'viewer' })
    expect(q('bug-state-action')).toBeNull()
    expect(q('bug-state-viewer')?.textContent).toBe('Only an owner or member can start a fix or change this bug.')
    render(FAILED, { fixGate: 'loading' })
    expect(q('bug-state-action')).toBeNull()
    expect(q('bug-state-viewer')).toBeNull()
  })
  it('the second Try again beside a blocking repo check follows the same rule', () => {
    const blocked: BugState = { ...FAILED, action: { kind: 'triage', label: 'See the failing check' }, repo_check: { checks: ['knip-all'], others: 0, since: '2026-11-30T12:00:00Z' } }
    render(blocked, { fixGate: 'viewer' })
    expect(q('bug-state-retry-secondary')).toBeNull()
    render(blocked, { fixGate: 'can' })
    expect(q('bug-state-retry-secondary')).not.toBeNull()
  })
})
