/**
 * @vitest-environment jsdom
 *
 * Item 28 of the live walk (2026-12-01): a Fixes queue row where the coding
 * agent answered instead of opening a PR carries the decision itself. "It is
 * fixed: close" and "Not a code bug" ask first, then close the report through
 * its own route; "already fixed" leads with closing as fixed.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body: unknown }>, check: null as unknown, patch: {} as unknown }))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { body?: string; method?: string } = {}) => {
    state.calls.push({ path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null })
    if (path.endsWith('/check-commit')) return { ok: true, data: state.check }
    return { ok: true, data: state.patch }
  },
}))
// No worker lanes: "Send to my worker" stays hidden.
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: { hosts: [], lanes: [] }, loading: false, error: null, reload: () => {} }) }))

import { AgentVerdictChoices } from './AgentVerdictChoices'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.calls = []
  state.check = null
  state.patch = {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function render(verdict: string, onDone = vi.fn(), checkCommit = false) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(AgentVerdictChoices, { reportId: 'r1', projectId: 'p1', verdict, onDone, checkCommit })))
  })
  return onDone
}
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
async function click(el: Element | null) {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}

describe('AgentVerdictChoices', () => {
  it('offers the decision on the row, closing as not a code bug only after asking', async () => {
    const done = await render('needs_human')
    const buttons = [...q('fixes-queue-decide')!.querySelectorAll('button')].map((b) => b.textContent)
    expect(buttons).toEqual(['Not a code bug', 'It is fixed: close'])
    expect(q('fixes-queue-decide-worker')).toBeNull()
    await click(q('fixes-queue-decide-dismissed'))
    expect(document.body.textContent).toContain('tells its reporter')
    expect(state.calls).toEqual([])
    await click([...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary'))!)
    expect(state.calls).toEqual([{ path: '/v1/admin/reports/r1', method: 'PATCH', body: { status: 'dismissed' } }])
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('"already fixed" leads with closing it as fixed', async () => {
    await render('already_fixed')
    const first = q('fixes-queue-decide')!.querySelector('button')!
    expect(first.textContent).toBe('It is fixed: close')
    await click(first)
    await click([...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary'))!)
    expect(state.calls[0]).toEqual({ path: '/v1/admin/reports/r1', method: 'PATCH', body: { status: 'fixed' } })
  })

  // Live walk 2026-12-04 (P1): the close had nowhere to say how it was fixed (ADR 0104).
  it('"How was it fixed?" goes with the close as fixed_how', async () => {
    await render('already_fixed')
    await click(q('fixes-queue-decide-fixed'))
    const field = q('fixed-how') as HTMLInputElement
    expect(field).not.toBeNull()
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field, 'PR #1346')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click([...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary'))!)
    expect(state.calls[0]).toEqual({ path: '/v1/admin/reports/r1', method: 'PATCH', body: { status: 'fixed', fixed_how: 'PR #1346' } })
  })

  // P2: "Check this commit" answers on the page; on the default branch it opens the close with the commit.
  it('a commit on the default branch opens the close with the commit as the evidence', async () => {
    state.check = { state: 'on_default', message: 'Commit 9af682825 is on the default branch of acme/app.', commitUrl: 'https://github.com/acme/app/commit/9af682825', closeNote: 'commit 9af682825 on the default branch of acme/app' }
    await render('already_fixed', vi.fn(), true)
    await click(q('fixes-queue-check-commit'))
    expect(q('fixes-queue-check-result')?.textContent).toContain('is on the default branch of acme/app')
    expect((q('fixed-how') as HTMLInputElement).value).toBe('commit 9af682825 on the default branch of acme/app')
    await click([...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary'))!)
    expect(state.calls.at(-1)).toEqual({ path: '/v1/admin/reports/r1', method: 'PATCH', body: { status: 'fixed', fixed_how: 'commit 9af682825 on the default branch of acme/app' } })
  })

  it('a commit it cannot confirm says why and closes nothing', async () => {
    state.check = { state: 'no_github', message: 'No GitHub repository is connected to this app.', commitUrl: null, closeNote: null }
    await render('already_fixed', vi.fn(), true)
    await click(q('fixes-queue-check-commit'))
    expect(q('fixes-queue-check-result')?.textContent).toBe('No GitHub repository is connected to this app.')
    expect(q('fixed-how')).toBeNull()
    expect(state.calls.map((c) => c.method)).toEqual(['POST'])
  })

  it('"Check this commit" only on an already-fixed verdict on the report page', async () => {
    await render('already_fixed')
    expect(q('fixes-queue-check-commit')).toBeNull()
    await render('needs_human', vi.fn(), true)
    expect(q('fixes-queue-check-commit')).toBeNull()
  })
})
