/**
 * @vitest-environment jsdom
 *
 * "Ask for changes" (2026-12-05): on a fix whose pull request is open, the
 * person writes what to change and an agent adds it to that pull request.
 * Only Start over, a choice of its own, closes it and starts the fix again
 * with that text. A refusal keeps the dialog and the text.
 */

import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method?: string; body: unknown }>,
  mutate: { ok: true } as unknown,
  // The app's fix agent (GET .../fix-agent), and the paths the dialog read.
  agent: 'claude_code' as string | null,
  reads: [] as Array<string | null>,
  // GET .../ask-options: an app whose asks do not continue the pull request yet, unless a test says so.
  options: { continues: false } as Record<string, unknown> | null,
  optionsError: null as string | null,
  payers: { cursor: true, accounts: [{ id: 'k1', label: 'Main', remaining: 40 }], auto: true, note: null } as unknown,
}))

vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    state.reads.push(path)
    if (path?.endsWith('/ask-options')) return { data: state.options, loading: false, error: state.optionsError, reload: () => {} }
    return { data: path && state.agent ? { agent: state.agent } : null, loading: false, error: null, reload: () => {} }
  },
}))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string) => {
    state.reads.push(path)
    return { ok: true, data: state.payers }
  },
  apiFetchMutate: async (path: string, opts: { body?: string; method?: string } = {}) => {
    state.calls.push({ path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null })
    return state.mutate
  },
}))

import { AskForChanges, canAskForChanges } from './AskForChanges'
import { fixRedoHeadline, startFixRedo } from '../../lib/fixTogether'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const OPEN = { id: 'f1', project_id: 'p1', pr_url: 'https://github.com/o/r/pull/1435', pr_number: 1435, pr_state: 'draft' as const, merged_at: null }

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.calls = []
  state.mutate = { ok: true }
  state.agent = 'claude_code'
  state.reads = []
  state.options = { continues: false }
  state.optionsError = null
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
    root.render(createElement(MemoryRouter, null, createElement(AskForChanges, { fix, onDone })))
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
async function choose(value: string) {
  const el = q('fix-ask-who') as HTMLSelectElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
/** Ask for changes, then its separate Start over. */
async function openStartOver() {
  await click(q('fix-ask-for-changes'))
  await click(q('fix-ask-start-over'))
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

  // Report 078fccc7: where asking cannot continue the pull request, it closed it instead.
  it('says it cannot continue before anything is written, and that path sends nothing', async () => {
    // An app whose asks do not continue yet, and a server from before it could say so.
    for (const options of [{ continues: false }, {}]) {
      state.options = options
      const done = await render(OPEN)
      await click(q('fix-ask-for-changes'))
      expect(document.body.textContent).toContain('Mushi Mushi cannot add changes to pull request #1435 yet. It stays open.')
      expect(q('fix-ask-for-changes-text')).toBeNull()
      expect(confirmBtn()).toBeUndefined()
      const buttons = [...document.querySelectorAll('[role="dialog"] button')].map((b) => b.textContent?.trim())
      expect(buttons.filter((b) => b && b !== '×')).toEqual(expect.arrayContaining(['Start over', 'Close']))
      await click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Close')!)
      expect(q('fix-ask-unavailable')).toBeNull()
      expect(done).not.toHaveBeenCalled()
    }
    expect(state.calls).toEqual([])
  })

  it('Start over is a choice of its own: opening it sends nothing, and Back leaves it', async () => {
    await render(OPEN)
    await openStartOver()
    expect(document.body.textContent).toContain('This closes pull request #1435 and starts again from the base branch.')
    expect(confirmBtn().textContent).toBe('Close it and redo the fix')
    await click(q('confirm-dialog-back'))
    expect(q('fix-ask-unavailable')).not.toBeNull()
    expect(state.calls).toEqual([])
  })

  it('Start over takes the text, closes the PR and redoes the fix in one request, then refreshes', async () => {
    state.mutate = {
      ok: true,
      data: { via: 'worker', lane: { id: 'l1', name: 'solo-boss' }, groups: [{ leadReportId: 'r1', reportIds: ['r1', 'r2', 'r3'] }], skipped: [], splitReason: null, notStarted: [], replaced: { number: 1435, url: OPEN.pr_url } },
    }
    const done = await render(OPEN)
    await openStartOver()
    expect(document.body.textContent).toContain('This closes pull request #1435 and starts again from the base branch.')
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

  it('Start over sends a review longer than 4,000 characters whole', async () => {
    state.mutate = {
      ok: true,
      data: { via: 'cloud', lane: null, groups: [{ leadReportId: 'r1', reportIds: ['r1'] }], skipped: [], splitReason: null, notStarted: [], replaced: { number: 1435, url: OPEN.pr_url } },
    }
    await render(OPEN)
    await openStartOver()
    const text = `${'Keep the existing branch. '.repeat(180)}PIN_PLAYWRIGHT_ON_THIS_BRANCH`
    expect(text.length).toBeGreaterThan(4000)
    expect(text.length).toBeLessThan(8000)
    await type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, text)
    expect(confirmBtn().disabled).toBe(false)
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).hasAttribute('maxlength')).toBe(false)
    await click(confirmBtn())
    expect(state.calls[0]!.path).toBe('/v1/admin/projects/p1/fixes/redo')
    expect((state.calls[0]!.body as { answer: string }).answer).toBe(text)
  })

  it('Start over refuses a review longer than 8,000 characters instead of cutting it', async () => {
    await render(OPEN)
    await openStartOver()
    await type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, 'x'.repeat(8000))
    expect(confirmBtn().disabled).toBe(false)
    await type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, 'x'.repeat(8003))
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).value).toHaveLength(8003)
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).hasAttribute('maxlength')).toBe(false)
    expect(confirmBtn().disabled).toBe(true)
  })

  it("can send it to the app's cloud agent instead", async () => {
    state.mutate = { ok: true, data: { via: 'cloud', lane: null, groups: [{ leadReportId: 'r1', reportIds: ['r1'] }], skipped: [], splitReason: null, notStarted: [], replaced: { number: 1435, url: OPEN.pr_url } } }
    await render(OPEN)
    await openStartOver()
    await click(q('fix-ask-via-cloud'))
    await type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, 'Keep it smaller.')
    await click(confirmBtn())
    expect((state.calls[0]!.body as { via: string }).via).toBe('cloud')
  })

  it('keeps the dialog and the text when the server refuses (the PR stays open)', async () => {
    state.mutate = { ok: false, error: { code: 'WORKER_TOO_OLD', message: 'The machine behind lane solo-boss runs a Mushi CLI that cannot pass your changes to its agent.' } }
    const done = await render(OPEN)
    await openStartOver()
    await type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, 'Keep Playwright.')
    await click(confirmBtn())
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).value).toBe('Keep Playwright.')
    expect(done).not.toHaveBeenCalled()
  })

  it('says what closed and what started', () => {
    const base = { via: 'worker' as const, lane: { id: 'l1', name: 'solo-boss' }, agent: null, skipped: [], splitReason: null, notStarted: [], replaced: { number: 1435, url: OPEN.pr_url } }
    expect(fixRedoHeadline({ ...base, groups: [{ leadReportId: 'r1', reportIds: ['r1', 'r2', 'r3'] }] })).toBe(
      'Pull request #1435 closed. Redoing it with your changes for 3 findings, on your worker lane solo-boss.',
    )
    expect(fixRedoHeadline({ ...base, groups: [], notStarted: [{ reportIds: ['r1'], reason: 'It could not be queued. Try again.' }] })).toBe(
      'Pull request #1435 closed. Nothing started again: It could not be queued. Try again.',
    )
  })
})

// Copy honesty (2026-12-07): a redo on an app whose fix agent is Cursor said "on Mushi cloud". The
// line names the runner the server says the new fix uses, and says nothing about where when it
// does not know.
describe('where the redo runs', () => {
  const redo = (data: Record<string, unknown>) => {
    state.mutate = { ok: true, data: { groups: [{ leadReportId: 'r1', reportIds: ['r1'] }], skipped: [], splitReason: null, notStarted: [], replaced: { number: 1435, url: OPEN.pr_url }, ...data } }
    return startFixRedo('p1', 'f1', 'Keep it smaller.', { via: 'cloud' })
  }
  const line = async (data: Record<string, unknown>) => {
    const res = await redo(data)
    if (!res.ok) throw new Error(res.message)
    return fixRedoHeadline(res.data)
  }

  it('names Cursor Cloud when the app fixes with the Cursor Cloud agent', async () => {
    expect(await line({ via: 'cloud', lane: null, agent: 'cursor_cloud' })).toBe(
      'Pull request #1435 closed. Redoing it with your changes for 1 finding, on Cursor Cloud.',
    )
  })
  it("names Mushi Mushi's own fix worker by its one name (walk r9 NEW 10: not \"Mushi cloud\")", async () => {
    expect(await line({ via: 'cloud', lane: null, agent: 'claude_code' })).toBe(
      'Pull request #1435 closed. Redoing it with your changes for 1 finding, on Mushi Mushi (Claude).',
    )
  })
  it('names the worker lane for a fix on your own machine', async () => {
    expect(await line({ via: 'worker', lane: { id: 'l1', name: 'solo-boss' }, agent: null })).toBe(
      'Pull request #1435 closed. Redoing it with your changes for 1 finding, on your worker lane solo-boss.',
    )
  })
  it('says nothing about where when the server does not say (an older server, or an unknown agent)', async () => {
    expect(await line({ via: 'cloud', lane: null })).toBe('Pull request #1435 closed. Redoing it with your changes for 1 finding.')
    expect(await line({ via: 'cloud', lane: null, agent: 'some_new_agent' })).toBe('Pull request #1435 closed. Redoing it with your changes for 1 finding.')
  })
})

// Copy honesty (2026-12-07): the dialog's cloud choice said "Mushi cloud" on an app whose fix agent is
// Cursor. It names the app's own agent now, read only once the dialog opens (a list renders one per row).
describe('AskForChanges cloud choice', () => {
  it('reads the fix agent only once the dialog is open', async () => {
    await render(OPEN)
    expect(state.reads.every((p) => p === null)).toBe(true)
    await openStartOver()
    expect(state.reads).toContain('/v1/admin/projects/p1/fix-agent')
  })

  it('names Cursor Cloud when the app fixes with the Cursor Cloud agent', async () => {
    state.agent = 'cursor_cloud'
    await render(OPEN)
    await openStartOver()
    expect(q('fix-ask-cloud-label')!.textContent).toBe('Cursor Cloud')
    expect(document.body.textContent).toContain('The worker that made it (Cursor Cloud if none did)')
  })

  it("names Mushi Mushi's own fix worker by its one name (walk r9 NEW 10: not \"Mushi cloud\")", async () => {
    await render(OPEN)
    await openStartOver()
    expect(q('fix-ask-cloud-label')!.textContent).toBe('Mushi Mushi (Claude)')
  })

  it('uses a neutral name when the agent is not known', async () => {
    state.agent = null
    await render(OPEN)
    await openStartOver()
    expect(q('fix-ask-cloud-label')!.textContent).toBe('Cloud agent')
    expect(document.body.textContent).toContain("The worker that made it (the app's cloud agent if none did)")
  })
})

// MB-007: asking continues the pull request; closing it is Start over, its own step.
describe('AskForChanges that continues the pull request', () => {
  const OPTIONS = { continues: true, runner: 'cursor_cloud', builtin: true, lanes: [{ id: 'l1', name: 'solo', ready: true }, { id: 'l2', name: 'old', ready: false }], laneId: null, startWith: 'k1', repoId: null }
  const SENT = { ok: true, data: { askId: 'a1', runner: 'cursor_cloud', lane: null, pr: { number: 1435, url: OPEN.pr_url } } }
  const open = async (options: Record<string, unknown> = {}) => {
    state.options = { ...OPTIONS, ...options }
    state.mutate = SENT
    const done = await render(OPEN)
    await click(q('fix-ask-for-changes'))
    return done
  }
  const write = (v: string) => type(q('fix-ask-for-changes-text') as HTMLTextAreaElement, v)

  it('sends a review longer than the old limits, whole, and the pull request stays open', async () => {
    const done = await open()
    const text = `${'Keep the existing branch. '.repeat(180)}PIN_PLAYWRIGHT_ON_THIS_BRANCH`
    expect(text.length).toBeGreaterThan(4000)
    expect(text.length).toBeLessThan(8000)
    await write(text)
    expect(confirmBtn().disabled).toBe(false)
    await click(confirmBtn())
    expect(state.calls[0]!.path).toBe('/v1/admin/projects/p1/fixes/ask')
    expect(state.calls[0]!.body).toMatchObject({ fixId: 'f1', answer: text, runner: 'cursor_cloud' })
    expect(state.calls.some((c) => c.path.endsWith('/redo'))).toBe(false)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('says the pull request stays open, and sends the words to Cursor on the account that paid', async () => {
    const done = await open()
    expect(document.body.textContent).toContain('An agent adds your changes to pull request #1435, on the same branch. The pull request stays open.')
    expect(document.body.textContent).not.toContain('This closes pull request')
    await write('  Keep Playwright.  ')
    await click(confirmBtn())
    expect(state.calls).toEqual([
      { path: '/v1/admin/projects/p1/fixes/ask', method: 'POST', body: { fixId: 'f1', answer: 'Keep Playwright.', runner: 'cursor_cloud', cursorKeyId: 'k1' } },
    ])
    expect(done).toHaveBeenCalledTimes(1)
  })

  // Live test run 3 (2026-12-07, lead: r17): a question that asked for no change got "Changes sent. Cursor adds
  // them to…". Telling a question from a change request is guesswork, so one neutral line serves both.
  it('the toast says where the ask went, not that changes are coming', async () => {
    // With no ToastProvider, useToast() logs each toast (lib/toast.tsx): success goes to console.log.
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    await open()
    await write('Do not change any code. Answer here only: is the group reachable from the keyboard?')
    await click(confirmBtn())
    expect(logged.mock.calls.find((c) => c[0] === '[toast:success]')).toEqual(['[toast:success]', 'Sent to Cursor on pull request #1435', 'It stays open until Cursor is done.'])
    logged.mockRestore()
  })

  it('waits for a choice when the account that paid cannot pay now', async () => {
    await open({ startWith: 'gone' })
    await write('Keep it.')
    expect(confirmBtn().disabled).toBe(true)
    expect(q('who-pays-note')!.textContent).toContain('Choose who pays')
  })

  it('sends it to a worker lane or to the fixer, with no Cursor account', async () => {
    await open()
    await write('Keep it.')
    await choose('l1')
    await click(confirmBtn())
    expect(state.calls[0]!.body).toEqual({ fixId: 'f1', answer: 'Keep it.', runner: 'worker', laneId: 'l1' })
    await click(q('fix-ask-for-changes'))
    await write('Again.')
    await choose('builtin')
    await click(confirmBtn())
    expect(state.calls[1]!.body).toEqual({ fixId: 'f1', answer: 'Again.', runner: 'builtin' })
  })

  it('does not offer a worker whose CLI is too old, nor the fixer on a combined fix', async () => {
    await open({ runner: 'worker', laneId: 'l2', builtin: false })
    await write('Keep it.')
    const option = (v: string) => (q('fix-ask-who') as HTMLSelectElement).querySelector(`option[value="${v}"]`) as HTMLOptionElement | null
    expect(option('l2')!.disabled).toBe(true)
    expect(option('builtin')).toBeNull()
    expect(q('fix-ask-old-lanes')!.textContent).toContain('old needs a newer Mushi CLI')
    expect(q('fix-ask-old-lanes')!.querySelector('a')!.getAttribute('href')).toBe('/pipeline')
    // The lane that made it can't take it: nobody is chosen for the person.
    expect(confirmBtn().disabled).toBe(true)
  })

  it('a refusal keeps the text; Start over then says it closes the pull request, and only then does', async () => {
    const done = await open()
    state.mutate = { ok: false, error: { code: 'CONFLICTS', message: 'Pull request #1435 conflicts with its base branch.', startOver: true } }
    await write('Keep it.')
    await click(confirmBtn())
    expect(q('fix-ask-refused')!.textContent).toContain('conflicts with its base branch. Start over, below, closes it and does the fix again.')
    expect(done).not.toHaveBeenCalled()
    await click(q('fix-ask-start-over'))
    expect(state.calls).toHaveLength(1)
    expect(document.body.textContent).toContain('This closes pull request #1435 and starts again from the base branch.')
    // Back returns to Ask for changes, text kept; nothing was sent.
    await click(q('confirm-dialog-back'))
    expect(document.body.textContent).toContain('The pull request stays open.')
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).value).toBe('Keep it.')
    expect(state.calls).toHaveLength(1)
    await click(q('fix-ask-start-over'))
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).value).toBe('Keep it.')
    // Start over runs in the cloud here (no worker made it): Who pays starts on the account that paid.
    expect((q('who-pays') as HTMLSelectElement).value).toBe('k1')
    await click(confirmBtn())
    expect(state.calls[1]!.path).toBe('/v1/admin/projects/p1/fixes/redo')
    expect(state.calls[1]!.body).toMatchObject({ via: 'auto', cursorKeyId: 'k1' })
  })

  it('refuses a long text instead of cutting it', async () => {
    await open()
    await write('x'.repeat(8000))
    expect(confirmBtn().disabled).toBe(false)
    await write('x'.repeat(8003))
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).value).toHaveLength(8003)
    expect((q('fix-ask-for-changes-text') as HTMLTextAreaElement).hasAttribute('maxlength')).toBe(false)
    expect(q('words-count')!.textContent).toContain('Too long by 3')
    expect(confirmBtn().disabled).toBe(true)
  })

  it('never falls back to closing when it could not check, or is still checking', async () => {
    state.options = null
    await render(OPEN)
    await click(q('fix-ask-for-changes'))
    expect(document.body.textContent).toContain('Checking this pull request')
    expect(confirmBtn().disabled).toBe(true)
    state.optionsError = 'down'
    await render({ ...OPEN })
    expect(q('fix-ask-options-error')!.textContent).toContain('still open')
    expect(confirmBtn().textContent).toBe('Try again')
    await click(confirmBtn())
    expect(state.calls).toEqual([])
  })
})
