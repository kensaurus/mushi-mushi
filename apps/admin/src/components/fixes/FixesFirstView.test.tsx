/**
 * @vitest-environment jsdom
 */

/**
 * /fixes disagreed with itself and with Home (console sweep, 2026-10-28):
 *   - "Ready to merge: None right now" while Home and /pipeline listed
 *     "6 PRs: approved and green, not queued to merge". Their checks had
 *     passed with a few skipped, which the PR's summary stores as "skipped".
 *   - "Stopped: 47 reports" under a status line saying "Stopped 48": the
 *     reasons only covered the newest 200 attempts loaded on the page.
 * ADR 0069 (2026-11-24): Ready to merge is drawn only when a fix is ready (it
 * is an action above the list); Stopped lives in the page's Automation section.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FixesReadyToMerge, FixesStoppedReasons } from './FixesFirstView'
import type { FixAttempt } from './types'
import { otherRetryAgent } from '../../lib/fixRetry'
import type { PipelineData } from '../../lib/pipeline'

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

function attempt(over: Partial<FixAttempt> & { id: string }): FixAttempt {
  return { report_id: `r-${over.id}`, agent: 'cursor_cloud', status: 'completed', started_at: '2026-10-27T00:00:00Z', ...over } as FixAttempt
}

const approvedSkippedSummary = attempt({
  id: 'fix-839',
  pr_url: 'https://github.com/kensaurus/mushi-mushi/pull/839',
  pr_number: 839,
  pr_state: 'open',
  commit_sha: '3dba53b',
  check_run_conclusion: 'skipped',
  review_verdict: 'merge',
  review_head_sha: '3dba53b',
  report_title: 'Pass rate label is wrong',
} as Partial<FixAttempt> & { id: string })

function pipelineWith(groups: Array<{ id: string; items: string[] }>): PipelineData {
  return {
    stages: [{ id: 'train', label: 'Release train', count: 0, stuck: 0, oldestAt: null, groups: groups.map((g) => ({ id: g.id, stage: 'train', tone: 'stuck', label: '', count: g.items.length, oldestAt: null, actions: [], settings: null, items: g.items.map((id) => ({ id })) })) }],
    trains: [],
  } as unknown as PipelineData
}

async function render(fixes: FixAttempt[], pipeline: PipelineData | null, stoppedTotal?: number) {
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(FixesReadyToMerge, { fixes, pipeline, busy: false, onQueue: vi.fn() }),
        createElement(FixesStoppedReasons, { fixes, projectId: 'p1', stoppedTotal, busy: false, onShowCause: vi.fn(), onRetry: vi.fn() }),
      ),
    )
  })
}

describe('FixesFirstView', () => {
  it('lists a PR /pipeline counts approved and green, even with a skipped check summary', async () => {
    await render([approvedSkippedSummary], pipelineWith([{ id: 'not_queued', items: ['fix-839'] }]))
    expect(container.querySelector('[data-testid="fixes-ready-fix-839"]')?.textContent).toContain('Pass rate label is wrong')
    expect(container.textContent).toContain('Fixes ready to merge: 1')
    // The verdict and CI are passed marks, not words on a grey chip.
    const pills = [...container.querySelectorAll('[data-testid="fixes-ready-fix-839"] [data-testid="status-pill"]')]
    expect(pills.map((p) => [p.getAttribute('data-status'), p.textContent])).toEqual([
      ['passed', 'Approved'],
      ['passed', 'CI passed'],
    ])
  })

  // /pipeline also files a PR whose AI review was skipped (no key) as
  // approved and green; that is not an Opus "merge" (2026-10-28 review).
  it('does not list a PR without an Opus merge verdict, even when /pipeline counts it green', async () => {
    const unreviewed = { ...approvedSkippedSummary, review_verdict: null, review_head_sha: null } as FixAttempt
    await render([unreviewed], pipelineWith([{ id: 'not_queued', items: ['fix-839'] }]))
    // Nothing ready: no section at all, not an empty card above the list.
    expect(container.querySelector('[data-testid="fixes-ready-fix-839"]')).toBeNull()
    expect(container.querySelector('#fixes-ready')).toBeNull()
  })

  it('does not list it when /pipeline does not count it ready', async () => {
    await render([approvedSkippedSummary], pipelineWith([{ id: 'hold', items: ['fix-839'] }]))
    expect(container.querySelector('[data-testid="fixes-ready-fix-839"]')).toBeNull()
    expect(container.querySelector('#fixes-ready')).toBeNull()
  })

  // Report e96a66a9: PR 303 had green CI and an Opus merge, so the list showed it
  // with "CI passed" while its merge-queue row was held on a conflict and a used-up key.
  it('does not list a green PR the merge queue holds', async () => {
    const green = { ...approvedSkippedSummary, check_run_conclusion: 'success' } as FixAttempt
    const pipeline = pipelineWith([{ id: 'held_followups_off', items: ['fix-839'] }])
    pipeline.stages[0].groups[0].items[0].queueId = 'q-1'
    await render([green], pipeline)
    expect(container.querySelector('[data-testid="fixes-ready-fix-839"]')).toBeNull()
    expect(container.querySelector('#fixes-ready')).toBeNull()
  })

  it('still lists a green PR /pipeline has not read', async () => {
    const green = { ...approvedSkippedSummary, check_run_conclusion: 'success' } as FixAttempt
    await render([green], pipelineWith([]))
    expect(container.querySelector('[data-testid="fixes-ready-fix-839"]')).not.toBeNull()
  })

  it('titles Stopped with the status line total and says what the reasons cover', async () => {
    const stopped = attempt({ id: 'f1', report_fix_state: 'failed', is_latest_attempt: true, status: 'failed', error: 'boom' } as Partial<FixAttempt> & { id: string })
    await render([stopped], null, 2)
    expect(container.textContent).toContain('Stopped: 2 reports')
    expect(container.textContent).toContain('Reasons for the newest 1.')
    // Each reason's count is a bar beside its number.
    expect(container.querySelector('[data-testid="fixes-stopped-reasons"] [data-testid="bar-cell-fill"]')).not.toBeNull()
  })

  // user-walk 2026-12-06: "Retry 0" for needs_human. The same agent gives the same answer, but
  // another one may not; the agent's other verdicts still offer no retry.
  it('offers a needs-a-person stop a retry with another agent, never the other verdicts', async () => {
    const human = attempt({ id: 'f2', report_id: 'r2', report_fix_state: 'failed', is_latest_attempt: true, status: 'failed', failure_category: 'needs_human', agent: 'claude_code', retryable: false } as Partial<FixAttempt> & { id: string })
    const done = attempt({ id: 'f3', report_id: 'r3', report_fix_state: 'failed', is_latest_attempt: true, status: 'failed', failure_category: 'already_fixed', agent: 'claude_code', retryable: false } as Partial<FixAttempt> & { id: string })
    await render([human, done], null)
    const retry = container.querySelector('[data-testid="fixes-stopped-needs_human-retry"]')
    expect(retry?.textContent).toBe('Retry 1 with another agent')
    // The person's own options stay beside it.
    expect(container.querySelector('[data-testid="fixes-stopped-needs_human-no-retry"]')?.textContent).toContain('a person must decide')
    expect(container.querySelector('[data-testid="fixes-stopped-already_fixed-retry"]')).toBeNull()
    expect(otherRetryAgent(['claude_code'])).toBe('cursor_cloud')
    expect(otherRetryAgent(['cursor_cloud'])).toBe('claude_code')
    expect(otherRetryAgent(['claude_code', 'cursor_cloud'])).toBe('auto')
  })
})

describe('FixesStoppedReasons for a viewer (lead, 2026-12-18)', () => {
  const stopped = attempt({ id: 'f9', report_fix_state: 'failed', is_latest_attempt: true, status: 'failed', error: 'boom', retryable: true } as Partial<FixAttempt> & { id: string })
  async function show(extra: Record<string, unknown>) {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(FixesStoppedReasons, { fixes: [stopped], projectId: 'p1', busy: false, onShowCause: vi.fn(), ...extra })))
    })
  }
  const retries = () => [...container.querySelectorAll('[data-testid$="-retry"]')]
  const viewerLines = () => [...container.querySelectorAll('[data-testid$="-viewer"]')].map((e) => e.textContent)
  it('an owner or a member gets Retry', async () => {
    await show({ onRetry: vi.fn() })
    expect(retries().length).toBeGreaterThan(0)
    expect(viewerLines()).toEqual([])
  })
  it('a viewer gets the line in its place', async () => {
    await show({ retryNote: 'Only an owner or member can start a fix' })
    expect(retries()).toEqual([])
    expect(viewerLines()).toEqual(['Only an owner or member can start a fix'])
  })
  it('while the role loads: neither', async () => {
    await show({ retryNote: null })
    expect(retries()).toEqual([])
    expect(viewerLines()).toEqual([])
  })
})
