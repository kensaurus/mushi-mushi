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

const state = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body: unknown }>, check: null as unknown, patch: {} as unknown, patchError: null as string | null, mutate: { ok: true } as unknown, payers: null as unknown, errors: [] as string[], gate: 'can' as 'can' | 'viewer' | 'loading' }))
vi.mock('../../lib/toast', async (importOriginal) => {
  const real = await importOriginal<{ useToast: () => Record<string, unknown> }>()
  const toast = { success: () => {}, error: (title: string, text?: string) => state.errors.push(`${title}: ${text ?? ''}`), info: () => {}, warning: () => {}, warn: () => {} }
  return { ...real, useToast: () => toast }
})
vi.mock('../../lib/fixGate', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), useFixGate: () => state.gate }))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { body?: string; method?: string } = {}) => {
    state.calls.push({ path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null })
    if (path.includes('/cursor-payers')) return state.payers
    if (path.endsWith('/check-commit')) return { ok: true, data: state.check }
    return state.patchError ? { ok: false, error: { message: state.patchError } } : { ok: true, data: state.patch }
  },
  apiFetchMutate: async (path: string, opts: { body?: string; method?: string } = {}) => {
    state.calls.push({ path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null })
    return state.mutate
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
  state.patchError = null
  state.mutate = { ok: true }
  state.payers = { ok: true, data: { cursor: false, accounts: [], auto: true, note: null } }
  state.gate = 'can'
  state.errors = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function render(verdict: string, onDone = vi.fn(), checkCommit = false, question: string | null = null) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(AgentVerdictChoices, { reportId: 'r1', projectId: 'p1', verdict, onDone, checkCommit, question })))
  })
  return onDone
}
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
async function click(el: Element | null) {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}
/** Opens the row's ⋯ menu (everything but the one recommended action lives there). */
async function openMore() {
  await click(q('fixes-queue-more'))
}

describe('AgentVerdictChoices', () => {
  // Owner 2026-12-06 (button hierarchy): one recommended action on the row, by the row's state; the
  // rest in ⋯ with the destructive one last.
  it('offers ONE recommended action, the rest in ⋯ with "Not a code bug" last; closing only after asking', async () => {
    const done = await render('needs_human', vi.fn(), false, 'Which plan gets it?')
    const buttons = [...q('fixes-queue-decide')!.querySelectorAll(':scope > button, :scope > span > button')].map((b) => b.textContent)
    expect(buttons).toEqual(['Answer and retry', '⋯'])
    expect(q('fixes-queue-decide-worker')).toBeNull()
    await openMore()
    expect([...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual(['It is fixed: close', 'Happened once, not reproducible', 'Not a code bug'])
    await click(q('fixes-queue-decide-dismissed'))
    expect(document.body.textContent).toContain('tells its reporter')
    expect(state.calls).toEqual([])
    await click([...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary'))!)
    expect(state.calls).toEqual([{ path: '/v1/admin/reports/r1', method: 'PATCH', body: { status: 'dismissed' } }])
    expect(done).toHaveBeenCalledTimes(1)
  })

  // F1/F14 (owner's live walk 2026-12-09): two more owner-chosen closes, each with its own reason.
  it('"Happened once, not reproducible" closes as not_reproducible; a security finding also offers Accept the risk', async () => {
    const done = await render('needs_human')
    await openMore()
    expect(q('fixes-queue-decide-accepted_risk')).toBeNull()
    await click(q('fixes-queue-decide-not_reproducible'))
    await click([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Close it')!)
    expect(state.calls.find((c) => c.method === 'PATCH')).toEqual({ path: '/v1/admin/reports/r1', method: 'PATCH', body: { status: 'dismissed', closed_reason: 'not_reproducible' } })
    expect(done).toHaveBeenCalledTimes(1)
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(AgentVerdictChoices, { reportId: 'r1', projectId: 'p1', verdict: 'not_actionable', onDone: vi.fn(), source: 'security_advisory' })))
    })
    await openMore()
    expect(q('fixes-queue-decide-accepted_risk')?.textContent).toBe('Accept the risk')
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
    await openMore()
    await click(q('fixes-queue-check-commit'))
    expect(q('fixes-queue-check-result')?.textContent).toContain('is on the default branch of acme/app')
    expect((q('fixed-how') as HTMLInputElement).value).toBe('commit 9af682825 on the default branch of acme/app')
    await click([...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary'))!)
    expect(state.calls.at(-1)).toEqual({ path: '/v1/admin/reports/r1', method: 'PATCH', body: { status: 'fixed', fixed_how: 'commit 9af682825 on the default branch of acme/app' } })
  })

  it('a commit it cannot confirm says why and closes nothing', async () => {
    state.check = { state: 'no_github', message: 'No GitHub repository is connected to this app.', commitUrl: null, closeNote: null }
    await render('already_fixed', vi.fn(), true)
    await openMore()
    await click(q('fixes-queue-check-commit'))
    expect(q('fixes-queue-check-result')?.textContent).toBe('No GitHub repository is connected to this app.')
    expect(q('fixed-how')).toBeNull()
    expect(state.calls.map((c) => c.method)).toEqual(['POST'])
  })

  it('"Check this commit" only on an already-fixed verdict on the report page', async () => {
    await render('already_fixed')
    await openMore()
    expect(q('fixes-queue-check-commit')).toBeNull()
    await openMore()
    await render('needs_human', vi.fn(), true)
    await openMore()
    expect(q('fixes-queue-check-commit')).toBeNull()
    await openMore()
    await render('already_fixed', vi.fn(), true)
    await openMore()
    expect(q('fixes-queue-check-commit')).not.toBeNull()
  })

  // Live 2026-12-05: the agent asked for an approved version and a test path; the row had nowhere to answer.
  const type = async (el: HTMLTextAreaElement | HTMLInputElement, value: string) => {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!
      set.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const confirmBtn = () => [...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary')) as HTMLButtonElement

  it('"Answer and retry" shows the question, takes the answer and retries once with it', async () => {
    const done = await render('needs_human', vi.fn(), false, 'The version named in the report is unverified.')
    await click(q('fixes-queue-answer'))
    expect(q('fixes-queue-answer-question')?.textContent).toContain('The version named in the report is unverified.')
    expect(confirmBtn().disabled).toBe(true)
    await type(q('fixes-queue-answer-text') as HTMLTextAreaElement, '  Pin @playwright/mcp@0.0.86.  ')
    expect(confirmBtn().disabled).toBe(false)
    await click(confirmBtn())
    expect(state.calls.filter((c) => c.method)).toEqual([{ path: '/v1/admin/fixes/dispatch', method: 'POST', body: { reportId: 'r1', projectId: 'p1', answer: 'Pin @playwright/mcp@0.0.86.' } }])
    expect(done).toHaveBeenCalledTimes(1)
    expect(q('fixes-queue-answer-text')).toBeNull()
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('Answer and retry sends the Cursor account the person picks, and waits when it could not be read', async () => {
    state.payers = { ok: true, data: { cursor: true, auto: true, note: null, accounts: [{ id: 'k1', label: 'First', remaining: 80 }, { id: 'k2', label: 'Second', remaining: 12 }] } }
    await render('needs_human', vi.fn(), false, 'Which file?')
    expect(state.calls).toEqual([])
    await click(q('fixes-queue-answer'))
    await type(q('fixes-queue-answer-text') as HTMLTextAreaElement, 'Use the second one.')
    const select = q('who-pays') as HTMLSelectElement
    await act(async () => {
      select.value = 'k2'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click(confirmBtn())
    expect(state.calls.find((c) => c.method === 'POST')?.body).toMatchObject({ answer: 'Use the second one.', cursorKeyId: 'k2' })

    state.payers = { ok: false, error: { message: 'down' } }
    await click(q('fixes-queue-answer'))
    await type(q('fixes-queue-answer-text') as HTMLTextAreaElement, 'Again.')
    expect((confirmBtn() as HTMLButtonElement).disabled).toBe(true)
  })

  it('a refused retry keeps the dialog and the answer, and moves nothing', async () => {
    state.mutate = { ok: false, error: { message: 'A fix for this report is already running.' } }
    state.errors = []
    const done = await render('not_actionable')
    await click(q('fixes-queue-answer'))
    await type(q('fixes-queue-answer-text') as HTMLTextAreaElement, 'Look in src/billing.')
    await click(confirmBtn())
    expect((q('fixes-queue-answer-text') as HTMLTextAreaElement).value).toBe('Look in src/billing.')
    expect(state.errors).toEqual(['Not started: A fix for this report is already running.'])
    expect(done).not.toHaveBeenCalled()
  })

  it('a refused close keeps the dialog and how it was fixed', async () => {
    state.patchError = 'The audit log did not answer.'
    const done = await render('already_fixed')
    await click(q('fixes-queue-decide-fixed'))
    await type(q('fixed-how') as HTMLInputElement, 'Fixed by hand in #44')
    await click([...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary') && b.closest('[role="dialog"]'))!)
    expect(state.calls.some((c) => c.method === 'PATCH')).toBe(true)
    expect(state.errors.join(' ')).toContain('The audit log did not answer.')
    expect((q('fixed-how') as HTMLInputElement).value).toBe('Fixed by hand in #44')
    expect(done).not.toHaveBeenCalled()
  })

  it('no answer box where an answer cannot move the fix on (already fixed, wrong repo)', async () => {
    await render('already_fixed')
    expect(q('fixes-queue-answer')).toBeNull()
    await render('wrong_repo')
    expect(q('fixes-queue-answer')).toBeNull()
  })
})

// F10/F17 (owner walk 2026-12-09): the agent answered "needs a person" or "not actionable" because the
// default branch already had the fix. The row leads with the close; answering stays one click away.
describe('AgentVerdictChoices: notes that say it is already fixed', () => {
  it('leads with "It is fixed: close" and keeps "Answer and retry" in the menu', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(AgentVerdictChoices, { reportId: 'r1', projectId: 'p1', verdict: 'needs_human', onDone: vi.fn(), saysFixed: true, question: 'Which plan gets it?' })))
    })
    expect(q('fixes-queue-decide')!.querySelector('button')!.textContent).toBe('It is fixed: close')
    await openMore()
    expect([...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toContain('Answer and retry')
  })
})

describe('AgentVerdictChoices: Sentry archived it and has not seen it since (F8)', () => {
  it('leads with "Not a code bug"; answering stays in the menu', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(AgentVerdictChoices, { reportId: 'r1', projectId: 'p1', verdict: 'not_actionable', onDone: vi.fn(), quietClose: { as: 'dismissed', since: '20 Dec' }, question: 'Which plan gets it?' })))
    })
    const close = q('fixes-queue-decide')!.querySelector('button')!
    expect(close.textContent).toBe('Close: not seen since 20 Dec')
    await openMore()
    expect([...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toContain('Answer and retry')
    // The question names the reason and the status behind it.
    await act(async () => { close.click() })
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')!.textContent).toContain('Archived in Sentry on 20 Dec, and not seen there since. Closes this bug as not a code bug')
  })
})

describe('AgentVerdictChoices without a network', () => {
  it('says at once that nothing is sent later, instead of a dialog whose button stays grey', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await render('needs_human')
    await act(async () => { q('fixes-queue-answer')!.click() })
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
    expect(state.errors).toEqual([expect.stringMatching(/^Not started: .*not sent later by itself/)])
    expect(state.calls).toEqual([])
    online.mockRestore()
  })
})

describe('AgentVerdictChoices for a viewer (lead, 2026-12-18)', () => {
  it('an owner or a member gets the choices; a viewer the line; nothing while the role loads', async () => {
    await render('needs_human')
    expect(q('fixes-queue-decide')).not.toBeNull()
    state.gate = 'viewer'
    await render('needs_human')
    expect(q('fixes-queue-decide')).toBeNull()
    expect(q('fixes-queue-decide-viewer')?.textContent).toBe('Only an owner or member can start a fix or close this bug.')
    state.gate = 'loading'
    await render('needs_human')
    expect(q('fixes-queue-decide')).toBeNull()
    expect(q('fixes-queue-decide-viewer')).toBeNull()
  })
})

// Report 818d37be: the row asked for an answer to findings that asked for nothing.
describe('AgentVerdictChoices: the agent asked for nothing', () => {
  it.each(['needs_human', 'not_actionable'])('%s: leads with Retry, never an answer or a close', async (verdict) => {
    await render(verdict)
    const lead = q('fixes-queue-decide')!.querySelector('button')!
    expect(lead.textContent).toBe('Retry')
    await openMore()
    expect([...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).not.toContain('Answer and retry')
  })

  it('the dialog says there is no question and starts with an empty box', async () => {
    const done = await render('needs_human')
    await click(q('fixes-queue-answer'))
    expect(document.body.textContent).toContain('The agent left no question')
    expect(document.body.textContent).not.toContain('stopped to ask you something')
    expect(q('fixes-queue-answer-question')).toBeNull()
    const go = [...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary') && !q('fixes-queue-decide')!.contains(b)) as HTMLButtonElement
    expect(go.disabled).toBe(false)
    await click(go)
    expect(state.calls.find((c) => c.path === '/v1/admin/fixes/dispatch')?.body).toEqual({ reportId: 'r1', projectId: 'p1' })
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('what the person adds goes as instructions, not as an answer to a question nobody asked', async () => {
    await render('needs_human')
    await click(q('fixes-queue-answer'))
    await act(async () => {
      const box = q('fixes-queue-answer-text') as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'It happens on a phone.')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click([...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary') && !q('fixes-queue-decide')!.contains(b))!)
    expect(state.calls.find((c) => c.path === '/v1/admin/fixes/dispatch')?.body).toEqual({ reportId: 'r1', projectId: 'p1', instructions: 'It happens on a phone.' })
  })
})
