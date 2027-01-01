/**
 * @vitest-environment jsdom
 *
 * The report page names the failing checks of its fix PR and offers the same
 * actions /pipeline does, disabled with the server's reason when they would
 * be refused (reports 9e2ec6f0, 69fcafcb).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  view: null as unknown,
  refuse: null as string | null,
  posts: [] as Array<{ path: string; body: unknown }>,
}))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { body?: string } = {}) => {
    if (path.startsWith('/v1/admin/pipeline/fix/')) return { ok: true, data: state.view }
    state.posts.push({ path, body: opts.body ? JSON.parse(opts.body) : null })
    if (state.refuse) return { ok: false, error: { message: state.refuse } }
    return { ok: true, data: { results: [{ id: 'f1', ok: true, message: 'GitHub is merging the base branch into it; CI runs again on the new commit.' }] } }
  },
}))

import { findingsPrefill, ReportFixActions } from './ReportFixActions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RERUN_OFF = 'The GitHub token cannot re-run workflows: give it Actions: Read and write (fine-grained token) or the workflow scope, in the GitHub connection.'

function view(over: Record<string, unknown> = {}) {
  return {
    generatedAt: '2026-10-27T00:00:00Z',
    stage: 'ci',
    groupId: 'ci_red',
    groupLabel: '1 PR: their own CI is red',
    tone: 'stuck',
    actions: ['ci_repair', 'rerun_ci', 'update_branch', 'close'],
    item: {
      id: 'f1',
      projectId: 'p1',
      reportId: 'r1',
      title: 'Home lesson rail crashes',
      repo: 'kensaurus/yen-yen',
      prNumber: 364,
      prUrl: 'https://github.com/kensaurus/yen-yen/pull/364',
      queueId: null,
      since: '2026-10-26T00:00:00Z',
      lastError: null,
      lastEventAt: null,
      lastEventLabel: null,
      failingChecks: ['Lint, typecheck, build, doctor'],
      review: null,
      queueDetail: null,
      blocked: { rerun_ci: RERUN_OFF },
    },
    ...over,
  }
}

let root: Root
let host: HTMLDivElement
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.posts = []
  state.refuse = null
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function render(child?: ReturnType<typeof createElement>, statusInHeader = false, askForChanges?: Parameters<typeof ReportFixActions>[0]['askForChanges']) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(ReportFixActions, { fixId: 'f1', statusInHeader, askForChanges }, child)))
  })
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

describe('ReportFixActions', () => {
  it('names the failing check whole and says where the fix is stuck', async () => {
    state.view = view()
    await render()
    expect(q('report-fix-actions')!.textContent).toContain('Stuck: their own CI is red')
    const checks = q('report-fix-failing-checks')!
    expect(checks.textContent).toContain('Lint, typecheck, build, doctor')
    expect(checks.querySelectorAll('span[class]').length).toBeGreaterThanOrEqual(1)
  })

  // Live walk 2026-12-01 (W6): "Stuck: the review asked for changes" sat under the header's
  // "Fix failed". With the status in the header, no second status line; the checks stay.
  it('with the bug status in the header, drops its own Stuck/Now line and keeps the failing checks', async () => {
    state.view = view()
    await render(undefined, true)
    expect(q('report-fix-status-line')).toBeNull()
    expect(q('report-fix-actions')!.textContent).not.toContain('Stuck:')
    expect(q('report-fix-failing-checks')!.textContent).toContain('Failing checks:')
  })

  it('disables Re-run CI with the server reason and keeps the actions that can work', async () => {
    state.view = view()
    await render()
    expect((q('report-fix-rerun_ci') as HTMLButtonElement).disabled).toBe(true)
    expect(q('report-fix-blocked')!.textContent).toContain('Re-run CI is off: The GitHub token cannot re-run workflows')
    expect((q('report-fix-update_branch') as HTMLButtonElement).disabled).toBe(false)
  })

  it('runs an action after the confirm and shows its result', async () => {
    state.view = view()
    await render()
    await act(async () => q('report-fix-update_branch')!.click())
    const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Update branch' && b.hasAttribute('data-primary'))!
    await act(async () => confirm.click())
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(state.posts[0]).toEqual({ path: '/v1/admin/pipeline/actions', body: { action: 'update_branch', fixIds: ['f1'] } })
    expect(q('report-fix-actions')!.textContent).toContain('CI runs again on the new commit')
  })

  it('a refused action keeps its question open and says why on the page too', async () => {
    state.view = view()
    state.refuse = 'GitHub did not answer.'
    await render()
    await act(async () => q('report-fix-update_branch')!.click())
    const confirm = () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Update branch' && b.hasAttribute('data-primary'))
    await act(async () => confirm()!.click())
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(state.posts).toHaveLength(1)
    expect(confirm()).toBeTruthy()
    expect(confirm()!.disabled).toBe(false)
    expect(q('report-fix-actions')!.textContent).toContain('GitHub did not answer.')
  })

  it('shows the page Merge with the actions, so "you decide" is decided here (2026-10-30)', async () => {
    state.view = view({ groupId: 'hold', groupLabel: '1 PR: the review says do not merge; you decide', actions: ['re_review', 'close'] })
    await render(createElement('button', { 'data-testid': 'merge-here' }, 'Merge draft PR 853'))
    const bar = q('report-fix-actions')!
    expect(bar.contains(q('merge-here'))).toBe(true)
    expect(bar.textContent).toContain('you decide')
  })

  it('still shows Merge when the fix sits in no pipeline group', async () => {
    state.view = view({ groupLabel: null, item: null, actions: [] })
    await render(createElement('button', { 'data-testid': 'merge-here' }, 'Merge PR #1'))
    expect(q('report-fix-actions')).toBeNull()
    expect(q('merge-here')).not.toBeNull()
  })

  // Report eac8064d (lead 2026-12-10): "Send for review changes" and "Ask for changes" were two controls for one thing,
  // and after two automatic rounds the first was off with no way to write the change yourself.
  describe('one "Ask for changes"', () => {
    const held = (blocked: Record<string, string> = {}) =>
      view({
        groupId: 'fix_first',
        groupLabel: '1 PR: the review asked for changes; no agent is making them',
        actions: ['followup', 're_review', 'close'],
        item: { ...(view().item as Record<string, unknown>), failingChecks: [], review: { verdict: 'fix_first', findings: ['Keep the empty state', 'Add a test for zero rows'], summary: null }, blocked },
      })
    const prefills: string[] = []
    const ask = ({ prefill }: { prefill: string }) => {
      prefills.push(prefill)
      return createElement('button', { 'data-testid': 'ask-here' }, 'Ask for changes')
    }

    it('drops the automatic "Send for review changes" beside it and starts from the findings', async () => {
      prefills.length = 0
      state.view = held()
      await render(undefined, true, ask)
      expect(q('ask-here')).not.toBeNull()
      expect(q('report-fix-followup')).toBeNull()
      expect(q('report-fix-re_review')).not.toBeNull()
      expect(q('report-fix-auto-stopped')).toBeNull()
      expect(prefills.at(-1)).toBe('Make the changes the AI review asked for:\n- Keep the empty state\n- Add a test for zero rows')
    })

    it('says when the automatic rounds are used up, once', async () => {
      state.view = held({ followup: 'Two automatic rounds already ran on this pull request.' })
      await render(undefined, true, ask)
      expect(q('report-fix-auto-stopped')!.textContent).toBe('Automatic review changes stopped: Two automatic rounds already ran on this pull request. Ask for changes, and say what to change yourself.')
      expect(q('report-fix-blocked')?.textContent ?? '').not.toContain('Two automatic rounds')
    })

    it('without Ask for changes on the page, the automatic one stays', async () => {
      state.view = held()
      await render(undefined, true)
      expect(q('report-fix-followup')).not.toBeNull()
    })

    it('findingsPrefill is empty with no findings', () => {
      expect(findingsPrefill([' ', ''])).toBe('')
    })
  })

  it('renders nothing when the fix sits in no pipeline group', async () => {
    state.view = view({ groupLabel: null, item: null, actions: [] })
    await render()
    expect(q('report-fix-actions')).toBeNull()
  })
})
