/**
 * @vitest-environment jsdom
 *
 * "Ask for changes" (2026-12-05): on a fix whose pull request is open, the
 * person writes what to change, and one request closes the PR and starts the
 * fix again with that text. A refusal keeps the dialog and the text.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body: unknown }>, mutate: { ok: true } as unknown }))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, opts: { body?: string; method?: string } = {}) => {
    state.calls.push({ path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null })
    return state.mutate
  },
}))

import { AskForChanges, canAskForChanges } from './AskForChanges'
import { fixRedoHeadline } from '../../lib/fixTogether'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const OPEN = { id: 'f1', project_id: 'p1', pr_url: 'https://github.com/o/r/pull/1435', pr_number: 1435, pr_state: 'draft' as const, merged_at: null }

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.calls = []
  state.mutate = { ok: true }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function render(fix: Parameters<typeof AskForChanges>[0]['fix'], onDone = vi.fn()) {
  await act(async () => {
    root.render(createElement(AskForChanges, { fix, onDone }))
  })
  return onDone
}
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
async function click(el: Element | null) {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}
async function type(el: HTMLTextAreaElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const confirmBtn = () => [...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary')) as HTMLButtonElement

describe('AskForChanges', () => {
  it('shows only for an open or draft pull request that has not merged', () => {
    expect(canAskForChanges(OPEN)).toBe(true)
    expect(canAskForChanges({ ...OPEN, pr_state: 'open' })).toBe(true)
    expect(canAskForChanges({ ...OPEN, pr_state: 'closed' })).toBe(false)
    expect(canAskForChanges({ ...OPEN, pr_state: 'merged', merged_at: '2026-12-05T10:00:00Z' })).toBe(false)
    expect(canAskForChanges({ ...OPEN, pr_url: undefined })).toBe(false)
    expect(canAskForChanges({ ...OPEN, project_id: undefined })).toBe(false)
  })

  it('renders nothing on a closed pull request', async () => {
    await render({ ...OPEN, pr_state: 'closed' })
    expect(q('fix-ask-for-changes')).toBeNull()
  })

  it('takes the text, closes the PR and redoes the fix in one request, then refreshes', async () => {
    state.mutate = {
      ok: true,
      data: { via: 'worker', lane: { id: 'l1', name: 'solo-boss' }, groups: [{ leadReportId: 'r1', reportIds: ['r1', 'r2', 'r3'] }], skipped: [], splitReason: null, notStarted: [], replaced: { number: 1435, url: OPEN.pr_url } },
    }
    const done = await render(OPEN)
    await click(q('fix-ask-for-changes'))
    expect(document.body.textContent).toContain('Mushi closes pull request #1435 and does this fix again with your words')
    expect(document.body.textContent).toContain('does not quote you')
    expect(confirmBtn().disabled).toBe(true)
    await type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, '  Keep Playwright pinned. Remove only Bash(*).  ')
    expect(confirmBtn().disabled).toBe(false)
    await click(confirmBtn())
    expect(state.calls).toEqual([
      { path: '/v1/admin/projects/p1/fixes/redo', method: 'POST', body: { fixId: 'f1', answer: 'Keep Playwright pinned. Remove only Bash(*).', via: 'auto' } },
    ])
    expect(done).toHaveBeenCalledTimes(1)
    expect(q('fix-ask-for-changes-text')).toBeNull()
  })

  it('can send it to Mushi cloud instead', async () => {
    state.mutate = { ok: true, data: { via: 'cloud', lane: null, groups: [{ leadReportId: 'r1', reportIds: ['r1'] }], skipped: [], splitReason: null, notStarted: [], replaced: { number: 1435, url: OPEN.pr_url } } }
    await render(OPEN)
    await click(q('fix-ask-for-changes'))
    await click(q('fix-ask-via-cloud'))
    await type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, 'Keep it smaller.')
    await click(confirmBtn())
    expect((state.calls[0]!.body as { via: string }).via).toBe('cloud')
  })

  it('keeps the dialog and the text when the server refuses (the PR stays open)', async () => {
    state.mutate = { ok: false, error: { code: 'WORKER_TOO_OLD', message: 'The machine behind lane solo-boss runs a Mushi CLI that cannot pass your changes to its agent.' } }
    const done = await render(OPEN)
    await click(q('fix-ask-for-changes'))
    await type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, 'Keep Playwright.')
    await click(confirmBtn())
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).value).toBe('Keep Playwright.')
    expect(done).not.toHaveBeenCalled()
  })

  it('says what closed and what started', () => {
    const base = { via: 'worker' as const, lane: { id: 'l1', name: 'solo-boss' }, skipped: [], splitReason: null, notStarted: [], replaced: { number: 1435, url: OPEN.pr_url } }
    expect(fixRedoHeadline({ ...base, groups: [{ leadReportId: 'r1', reportIds: ['r1', 'r2', 'r3'] }] })).toBe(
      'Pull request #1435 closed. Redoing it with your changes for 3 findings, on your worker lane solo-boss.',
    )
    expect(fixRedoHeadline({ ...base, groups: [], notStarted: [{ reportIds: ['r1'], reason: 'It could not be queued. Try again.' }] })).toBe(
      'Pull request #1435 closed. Nothing started again: It could not be queued. Try again.',
    )
  })
})
