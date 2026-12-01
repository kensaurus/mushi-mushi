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

const state = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body: unknown }> }))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { body?: string; method?: string } = {}) => {
    state.calls.push({ path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null })
    return { ok: true, data: {} }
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
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function render(verdict: string, onDone = vi.fn()) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(AgentVerdictChoices, { reportId: 'r1', projectId: 'p1', verdict, onDone })))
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
})
