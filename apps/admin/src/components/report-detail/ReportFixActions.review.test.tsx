/**
 * @vitest-environment jsdom
 *
 * Owner's live walk 2026-12-09 (F5, F25, F3): with "The review says not to merge PR #N. Read why,
 * then decide" in the header, the page offered Merge (off), Re-run review and Close PR, but not the
 * review's reasons and not "Ask for changes". Both sit with the PR's actions now.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ view: null as unknown }))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string) => (path.startsWith('/v1/admin/pipeline/fix/') ? { ok: true, data: state.view } : { ok: true, data: {} }),
}))

import { ReportFixActions, reviewHolds } from './ReportFixActions'
import { AskForChanges } from '../fixes/AskForChanges'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function view(review: { verdict: string | null; summary: string | null; findings: string[] } | null) {
  return {
    generatedAt: '2026-12-09T00:00:00Z',
    stage: 'review',
    groupId: 'review_hold',
    groupLabel: '1 PR: the review says not to merge',
    tone: 'stuck',
    actions: ['re_review', 'close'],
    item: {
      id: 'f1', projectId: 'p1', reportId: 'r1', title: 'Save fires twice', repo: 'o/r', prNumber: 1613, prUrl: 'https://github.com/o/r/pull/1613',
      queueId: null, since: '2026-12-08T00:00:00Z', lastError: null, lastEventAt: null, lastEventLabel: null, failingChecks: [], review, queueDetail: null,
    },
  }
}

let root: Root
let host: HTMLDivElement
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
})

async function render() {
  // The real action, as the bug page passes it: the same PR continues (AskForChanges).
  const ask = createElement(AskForChanges, { fix: { id: 'f1', project_id: 'p1', pr_url: 'https://github.com/o/r/pull/1613', pr_number: 1613, pr_state: 'open', merged_at: null } })
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(ReportFixActions, { fixId: 'f1', statusInHeader: true, askForChanges: ask })))
  })
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

describe('the review said not to merge (F5)', () => {
  it('lists its findings and offers Ask for changes beside Re-run review and Close PR', async () => {
    state.view = view({ verdict: 'fix_first', summary: 'Two problems.', findings: ['The retry loop never stops on a 401.', 'No test covers the double submit.'] })
    await render()
    const block = q('report-fix-review')!
    expect(block.textContent).toContain('What the review asks you to change first')
    expect([...q('report-fix-review-findings')!.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'The retry loop never stops on a 401.',
      'No test covers the double submit.',
    ])
    expect(q('report-fix-review-ask')?.querySelector('[data-testid="fix-ask-for-changes"]')?.textContent).toBe('Ask for changes')
    expect(q('report-fix-actions')!.textContent).toContain('Close PR')
    expect(comprehensionProblems(q('report-fix-actions')!)).toEqual([])
  })

  it('a hold with only a summary shows the summary', async () => {
    state.view = view({ verdict: 'hold', summary: 'It changes the billing rules; a person must decide.', findings: [] })
    await render()
    expect(q('report-fix-review')!.textContent).toContain('Why the review says not to merge')
    expect(q('report-fix-review')!.textContent).toContain('It changes the billing rules; a person must decide.')
  })

  it('says nothing about the review when it said merge, or did not run', async () => {
    for (const review of [{ verdict: 'merge', summary: 'Looks right.', findings: [] }, null]) {
      state.view = view(review)
      await render()
      expect(q('report-fix-review')).toBeNull()
    }
    expect(reviewHolds({ verdict: 'fix_first' })).toBe(true)
    expect(reviewHolds({ verdict: 'merge' })).toBe(false)
  })
})
