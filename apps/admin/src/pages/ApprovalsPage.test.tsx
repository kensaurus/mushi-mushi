/**
 * @vitest-environment jsdom
 */

/**
 * "Waiting for your OK" (ADR 0088): a key's merge or fix request waits here.
 * Pending requests come first with who asked and when they expire; Approve
 * and Decline post the person's answer with the optional note; a refused
 * merge shows the server's reason on the row; the server's deep link
 * (?id=) loads every request and highlights that one.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Approval } from '../lib/approvals'

const state = vi.hoisted(() => ({ approvals: [] as unknown[], paths: [] as string[], reload: vi.fn() }))
const mocks = vi.hoisted(() => ({ apiFetchMutate: vi.fn(), toastSuccess: vi.fn() }))

vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    if (path) state.paths.push(path)
    return { data: { approvals: state.approvals }, loading: false, error: null, errorCode: null, reload: state.reload, lastFetchedAt: null, isValidating: false }
  },
}))
vi.mock('../lib/supabase', () => ({ apiFetchMutate: mocks.apiFetchMutate }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: mocks.toastSuccess, error: vi.fn() }) }))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title }: { title: string }) => createElement('h1', null, title),
}))

import { ApprovalsPage } from './ApprovalsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FUTURE = new Date(Date.now() + 20 * 3600_000).toISOString()

function approval(over: Partial<Approval> = {}): Approval {
  return {
    id: 'a1',
    projectId: 'p1',
    kind: 'fix_merge',
    target: { fixAttemptId: 'f1', prNumber: 42, repo: 'acme/app', headSha: 'sha1' },
    summary: 'Merge PR #42 in acme/app: fix lesson crash',
    status: 'pending',
    requestedBy: { keyPrefix: 'mushi_test01', userId: 'u1', via: 'mcp' },
    approverUserId: null,
    decidedVia: null,
    reason: null,
    result: null,
    createdAt: new Date().toISOString(),
    expiresAt: FUTURE,
    decidedAt: null,
    ...over,
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  state.approvals = []
  state.paths = []
  state.reload.mockReset()
  mocks.apiFetchMutate.mockReset()
  mocks.toastSuccess.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(url = '/approvals') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ApprovalsPage)))
  })
}

const button = (label: string, scope: ParentNode = container) =>
  [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined

describe('ApprovalsPage', () => {
  it('says nothing is waiting when the list is empty', async () => {
    await render()
    expect(container.querySelector('[data-testid="approvals-status"]')!.textContent).toBe('Nothing is waiting for your OK.')
    expect(state.paths.at(-1)).toBe('/v1/admin/approvals?status=pending')
  })

  it('lists a pending merge with the key that asked, and approves it with the note', async () => {
    state.approvals = [approval()]
    await render()
    expect(container.querySelector('[data-testid="approvals-status"]')!.textContent).toBe('1 request is waiting for your OK.')
    const row = container.querySelector('[data-testid="approval-a1"]')!
    expect(row.textContent).toContain('Merge PR #42 in acme/app')
    expect(row.textContent).toContain('key mushi_test01… (mcp)')
    expect(row.textContent).toContain('expires')

    const note = row.querySelector('input') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(note, 'Read the diff')
      note.dispatchEvent(new Event('input', { bubbles: true }))
    })
    mocks.apiFetchMutate.mockResolvedValueOnce({
      ok: true,
      data: { approval: approval({ status: 'approved', result: { merged: true, sha: 'm1' } }) },
    })
    await act(async () => button('Approve', row)!.click())
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith('/v1/admin/approvals/a1/approve', { method: 'POST', body: JSON.stringify({ reason: 'Read the diff' }) })
    expect(row.querySelector('[data-testid="approval-outcome"]')!.textContent).toBe('Approved and merged.')
    expect(mocks.toastSuccess).toHaveBeenCalled()
    expect(state.reload).toHaveBeenCalled()
  })

  it('shows the server\'s reason when an approved merge was refused by a gate', async () => {
    state.approvals = [approval()]
    await render()
    const row = container.querySelector('[data-testid="approval-a1"]')!
    mocks.apiFetchMutate.mockResolvedValueOnce({
      ok: false,
      error: { code: 'CI_FAILED', message: 'CI failed on this commit: test.' },
      data: { approval: approval({ status: 'failed', result: { code: 'CI_FAILED', message: 'CI failed on this commit: test.' } }) },
    })
    await act(async () => button('Approve', row)!.click())
    expect(row.querySelector('[data-testid="approval-outcome"]')!.textContent).toBe('Approved, but not done: CI failed on this commit: test.')
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  // ADR 0132: a high-risk merge nobody read. Never a generic failure or a silent stuck row.
  it('approving before the diff was read: the reason, "Open the diff to review" to the bug, and the request still waits', async () => {
    state.approvals = [approval()]
    await render()
    const row = container.querySelector('[data-testid="approval-a1"]')!
    mocks.apiFetchMutate.mockResolvedValueOnce({
      ok: false,
      error: { code: 'DIFF_NOT_READ', message: 'Open the diff and read it before merging this change: it touches sign-in. This request still waits for your OK.' },
      data: { approval: approval(), next: { label: 'Open the diff to review', reportId: 'rep-9', fixAttemptId: 'f1' } },
    })
    await act(async () => button('Approve', row)!.click())
    expect(row.textContent).toContain('Open the diff and read it before merging this change: it touches sign-in.')
    const link = row.querySelector('[data-testid="approval-next-step"]') as HTMLAnchorElement
    expect(link.textContent).toBe('Open the diff to review')
    expect(link.getAttribute('href')).toContain('/reports/rep-9')
    // Still waiting: Approve is offered again once the diff is read.
    expect(button('Approve', row)).toBeDefined()
  })

  it('an approved merge the gate refused later keeps the reason and the link on the row', async () => {
    state.approvals = [approval({
      status: 'failed',
      decidedAt: new Date().toISOString(),
      result: {
        code: 'DIFF_NOT_READ',
        message: 'Open the diff and read it before merging this change: it touches deleting data. A review on GitHub counts too.',
        next: { label: 'Open the diff to review', reportId: 'rep-9', fixAttemptId: 'f1' },
      },
    })]
    await render('/approvals?status=all')
    const row = container.querySelector('[data-testid="approval-a1"]')!
    expect(row.querySelector('[data-testid="approval-outcome"]')!.textContent).toBe(
      'Approved, but not done: Open the diff and read it before merging this change: it touches deleting data. A review on GitHub counts too.',
    )
    expect((row.querySelector('[data-testid="approval-next-step"]') as HTMLAnchorElement).getAttribute('href')).toContain('/reports/rep-9')
  })

  it('a refusal for another reason offers no diff link', async () => {
    state.approvals = [approval({ status: 'failed', decidedAt: new Date().toISOString(), result: { code: 'CI_FAILED', message: 'CI failed.' } })]
    await render('/approvals?status=all')
    expect(container.querySelector('[data-testid="approval-next-step"]')).toBeNull()
  })

  it('declines without a note', async () => {
    state.approvals = [approval({ kind: 'fix_dispatch', summary: 'Start a fix agent on report 1234abcd' })]
    await render()
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { id: 'a1', status: 'declined' } })
    await act(async () => button('Decline')!.click())
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith('/v1/admin/approvals/a1/decline', { method: 'POST', body: '{}' })
  })

  it('a deep link loads answered requests too and highlights the one it names', async () => {
    state.approvals = [approval({ id: 'a2', status: 'declined', reason: 'Not now' }), approval()]
    await render('/approvals?id=a2')
    expect(state.paths.at(-1)).toBe('/v1/admin/approvals?status=all')
    expect(container.querySelector('[data-testid="approval-a2"]')!.getAttribute('data-focused')).toBe('true')
    expect(container.querySelector('[data-testid="approval-a2"]')!.textContent).toContain('Declined: Not now')
    expect(button('Show answered requests')).toBeUndefined()
  })
})

// ADR 0170: settings an agent suggests are one plan with a tick box per row, one press and one undo.
describe('a setup plan', () => {
  const ROWS = [
    { set: 'button.colour', what: 'Feedback button colour', was: 'auto', to: '#3b5bdb', why: 'Your brand blue' }, // mushi-mushi-allowlist: a person's own colour
    { set: 'button.corner', what: 'Feedback button corner', was: 'bottom-right', to: 'bottom-left', why: 'The chat sits on the right' },
    { set: 'alerts.fixReady', what: 'Alert: fix ready to look at', was: true, to: false, why: '' },
  ]
  const plan = (over: Partial<Approval> = {}) =>
    approval({ kind: 'settings_setup', summary: 'Change 3 settings: x', target: { wish: 'Our blue, bottom left', rows: ROWS, already: [], notes: ['The code of your app wins.'] }, ...over })
  const pressed = (states: string[], extra = {}) => plan({ status: 'approved', decidedAt: new Date().toISOString(), result: { rows: ROWS.map((r, i) => ({ ...r, state: states[i] })), ...extra } })
  const row = () => container.querySelector('[data-testid="approval-a1"]')!

  it('shows the wish, and every value before and after in words', async () => {
    state.approvals = [plan()]
    await render()
    expect(row().textContent).toContain('Our blue, bottom left')
    expect(row().querySelector('[data-testid="setup-row-button.colour"]')!.textContent).toMatch(/Now: Automatic→New: #3b5bdb/) // mushi-mushi-allowlist: a person's own colour
    expect(row().querySelector('[data-testid="setup-row-button.corner"]')!.textContent).toMatch(/Bottom right.*Bottom left.*The chat sits on the right/)
    expect(row().querySelector('[data-testid="setup-row-alerts.fixReady"]')!.textContent).toMatch(/On.*Off/)
    expect(row().textContent).toContain('The code of your app wins.')
  })

  it('sends only the rows left ticked, then offers the undo', async () => {
    state.approvals = [plan()]
    await render()
    await act(async () => (row().querySelector('[data-testid="setup-row-button.corner"] input') as HTMLInputElement).click())
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { approval: pressed(['set', 'out', 'set']) } })
    await act(async () => button('Change 2 settings', row())!.click())
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith('/v1/admin/approvals/a1/approve', { method: 'POST', body: JSON.stringify({ only: ['button.colour', 'alerts.fixReady'] }) })
    // The page stays on this plan: it asks for every request, so the row does not vanish with its undo.
    expect(state.paths.at(-1)).toBe('/v1/admin/approvals?status=all')
    expect(row().querySelector('[data-testid="approval-outcome"]')!.textContent).toBe('2 settings changed.')
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { approval: pressed(['back', 'out', 'back'], { undoneAt: 'x' }) } })
    state.approvals = [pressed(['set', 'out', 'set'])]
    await act(async () => button('Undo', row())!.click())
    expect(mocks.apiFetchMutate).toHaveBeenLastCalledWith('/v1/admin/approvals/a1/undo', { method: 'POST' })
    expect(row().querySelector('[data-testid="approval-outcome"]')!.textContent).toBe('Undone. Everything is back to before.')
    expect(button('Undo', row())).toBeUndefined()
  })

  it('with nothing ticked there is nothing to press', async () => {
    state.approvals = [plan()]
    await render()
    for (const box of row().querySelectorAll('input')) await act(async () => box.click())
    expect(button('Tick at least one', row())!.disabled).toBe(true)
  })

  it('says who asked: an agent with its key, or the questions in Set up', async () => {
    state.approvals = [plan()]
    await render()
    expect(row().textContent).toContain('Settings your agent suggests · asked by key mushi_test01… (mcp)')
    state.approvals = [plan({ requestedBy: { keyPrefix: null, userId: 'u1', via: null } })]
    await render()
    expect(row().textContent).toContain('From the questions in Set up')
  })

  it('says what was left alone, and when a newer plan took its place', async () => {
    state.approvals = [pressed(['set', 'changed', 'set'])]
    await render('/approvals?status=all')
    expect(row().querySelector('[data-testid="approval-outcome"]')!.textContent).toBe('2 settings changed. 1 left alone because you changed it since.')
    state.approvals = [plan({ status: 'approved', result: null })]
    await render('/approvals?status=all')
    expect(row().querySelector('[data-testid="approval-outcome"]')!.textContent).toContain('Look at the settings')
    state.approvals = [plan({ status: 'expired', result: { replaced: true } })]
    await render('/approvals?status=all')
    expect(row().querySelector('[data-testid="approval-outcome"]')!.textContent).toContain('newer plan')
    expect(row().querySelector('input')).toBeNull()
  })

  it('a press that failed keeps the plan and says why', async () => {
    state.approvals = [plan()]
    await render()
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: false, error: { code: 'FORBIDDEN', message: 'Only owners and admins of this app can press this.' } })
    await act(async () => button('Change 3 settings', row())!.click())
    expect(row().textContent).toContain('Only owners and admins of this app can press this.')
    expect(button('Change 3 settings', row())).toBeDefined()
  })
})
