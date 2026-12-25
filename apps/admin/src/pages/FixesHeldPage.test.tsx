/**
 * @vitest-environment jsdom
 */

/**
 * Fixes, "Shipped past a hold" (review r3 P0-2; D22, 2026-12-10): each held fix that shipped in a
 * batch with no person deciding shows its risk, the AI review's summary, its diff and two decisions.
 * "I read it: fine" sends the decision with the browser's automation signals (an agent's browser is
 * refused on the server); "Needs a fix" asks what is wrong before it reopens the bug. The rows pass
 * the comprehension guard.
 *
 * R4-2 (2026-12-10): "fine" goes through "Verify it's you" first, which lists the fix, and is sent
 * with `personProof: true`; "Needs a fix" may be saved without the check, then not counted.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ calls: [] as Array<{ path: string; init: { method?: string; body?: string } }> }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null }) }))
vi.mock('../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: vi.fn(async () => ({
    ok: true,
    status: {
      factors: [{ id: 'f1', type: 'webauthn', name: 'Laptop', createdAt: '2026-12-01T00:00:00Z', alertedAt: '2026-12-01T00:00:00Z', confirmedAt: null, counts: true }],
      hasFactor: true,
      canProve: true,
      pending: [],
      windowSeconds: 120,
      alertsSent: 0,
      // A server that offers passkeys (the person here has one).
      passkeys: true,
      agent: false,
    },
  })),
  verifyItsYou: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string, init: { method?: string; body?: string }) => {
    api.calls.push({ path, init })
    return { ok: true, data: { reopened: true, rechecked: [] } }
  }),
}))

import { SignOffDetail } from '../components/signoffs/SignOffInbox'
import { decideHeldBatchRequest, heldPersonWords, heldRowState, heldRowsShown, heldShipLine, riskLine, type HeldFixRow } from '../lib/heldFixes'
import { comprehensionProblems } from '../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  api.calls = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const row = (over: Partial<HeldFixRow> = {}): HeldFixRow => ({
  attemptId: '6000000e-0000-4000-8000-000000000001',
  reportId: '4000000e-0000-4000-8000-000000000001',
  reportTitle: 'Sign-in loops back to the login page',
  prNumber: 1414,
  prUrl: 'https://github.com/acme/app/pull/1414',
  diffUrl: 'https://github.com/acme/app/pull/1414/files',
  batchPrNumber: 1418,
  batchPrUrl: 'https://github.com/acme/app/pull/1418',
  shippedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  verdict: 'hold',
  reviewSummary: 'The fix changes the sign-in redirect without a test.',
  high: true,
  areas: ['sign-in'],
  highFiles: ['src/lib/auth/session.ts', 'src/lib/auth/redirect.ts'],
  person: null,
  decidedAt: null,
  note: null,
  cameBack: false,
  pending: false,
  ...over,
})

function render(rows: HeldFixRow[], onDone = () => {}) {
  act(() =>
    root.render(
      createElement(MemoryRouter, null, ...rows.map((r) => createElement(SignOffDetail, { key: r.attemptId, row: r, projectId: 'p1', onDone }))),
    ),
  )
}
const click = async (el: Element | null) => {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}
const inDialog = (id: string) => document.body.querySelector(`[data-testid="${id}"]`)

describe('SignOffDetail (the selected fix)', () => {
  it('shows the risk, the ship, the AI review and the diff link', () => {
    render([row()])
    const text = container.textContent ?? ''
    expect(text).toContain('Fix #1414 shipped in #1418')
    expect(text).toContain('AI review: hold')
    expect(text).toContain('Nobody read it yet')
    expect(container.querySelector('[data-testid="fixes-held-risk"]')!.textContent).toBe('High risk: sign-in (src/lib/auth/session.ts and 1 more)')
    expect(text).toContain('without a test')
    expect(container.querySelector('a[href="https://github.com/acme/app/pull/1414/files"]')).not.toBeNull()
    expect(container.querySelector('[data-status-word]')!.getAttribute('data-status-word')).toBe('needs_you')
  })

  // Walk r9 #38: "Passing the `fix_events` HTTP status…" read as Mushi Mushi's own sentence.
  it("labels the AI review's own words and shows code in it as code", () => {
    render([row({ reviewSummary: 'Hold this PR. Passing the `fix_events` HTTP status to the error handler fixes the 525.' })])
    const p = container.querySelector('[data-testid="fixes-held-review"]')!
    expect(p.textContent).toBe('AI reviewer: Hold this PR. Passing the fix_events HTTP status to the error handler fixes the 525.')
    expect(p.querySelector('code')!.textContent).toBe('fix_events')
  })

  it('"I read it: fine" verifies it is you first, then sends the decision with the proof, and says so when the browser is driven by automation', async () => {
    const done = vi.fn()
    render([row()], done)
    await click(container.querySelector('[data-testid="fixes-held-fine"]'))
    // R4-2: the dialog lists the fix before the prompt, and nothing is sent yet; a gate has no way past it.
    expect(inDialog('verify-its-you-items')!.textContent).toContain('Fix #1414: Sign-in loops back to the login page')
    expect(inDialog('verify-its-you-skip')).toBeNull()
    expect(api.calls).toHaveLength(0)
    await click(inDialog('verify-its-you-go'))
    expect(api.calls).toHaveLength(1)
    expect(api.calls[0]!.path).toBe('/v1/admin/projects/p1/held-fixes/6000000e-0000-4000-8000-000000000001/decide')
    expect(JSON.parse(api.calls[0]!.init.body!)).toEqual({ outcome: 'fine', personProof: true })
    expect(done).toHaveBeenCalled()
    // An agent's browser (navigator.webdriver) declares itself; the server then refuses it.
    Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true })
    try {
      await click(container.querySelector('[data-testid="fixes-held-fine"]'))
      await click(inDialog('verify-its-you-go'))
      expect(JSON.parse(api.calls[1]!.init.body!)).toMatchObject({ outcome: 'fine', personProof: true, automated: true, automationSignals: { webdriver: true } })
    } finally {
      Object.defineProperty(navigator, 'webdriver', { value: false, configurable: true })
    }
  })

  it('"Needs a fix" asks what is wrong first, and saves nothing without it', async () => {
    render([row()])
    await click(container.querySelector('[data-testid="fixes-held-needs-fix"]'))
    const reopen = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Reopen the bug'))!
    expect(reopen.disabled).toBe(true)
    expect(container.querySelector('textarea[data-testid="fixes-held-note"]')).not.toBeNull()
    expect(api.calls).toHaveLength(0)
  })

  it('"Needs a fix" can be saved without verifying: sent without the proof, and said not to count', async () => {
    render([row()])
    await click(container.querySelector('[data-testid="fixes-held-needs-fix"]'))
    const note = container.querySelector('textarea[data-testid="fixes-held-note"]') as HTMLTextAreaElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, 'Still loops on Safari.')
      note.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Reopen the bug'))!)
    expect(api.calls).toHaveLength(0)
    await click(inDialog('verify-its-you-skip'))
    expect(api.calls).toHaveLength(1)
    expect(JSON.parse(api.calls[0]!.init.body!)).toEqual({ outcome: 'needs_fix', note: 'Still loops on Safari.' })
    expect(container.textContent).toContain('Not counted as yours')
  })

  it('a decided row has no buttons and says who decided', () => {
    render([row({ person: 'cleared', decidedAt: '2026-12-10T00:00:00Z' }), row({ attemptId: 'b', person: 'needs_fix', note: 'Still loops on Safari.' })])
    expect(container.querySelector('[data-testid="fixes-held-fine"]')).toBeNull()
    expect(container.textContent).toContain('A person said fine')
    expect(container.textContent).toContain('Note: Still loops on Safari.')
  })

  // The page shows one fix at a time (spec §3.4), so each is checked on its own; the queue is
  // checked with the page (FixesHeldPage.signOffs.test.tsx).
  it('passes the comprehension check', () => {
    for (const r of [row(), row({ attemptId: 'b', prNumber: 1416, high: false, areas: [], highFiles: [], verdict: 'fix_first', cameBack: true, reportTitle: 'Totals off by one', reviewSummary: 'The total skips the last row; no test covers it.' })]) {
      render([r])
      expect(comprehensionProblems(container), r.attemptId).toEqual([])
    }
  })
})

describe('heldFixes helpers', () => {
  it('"I read them: fine" sends every ticked fix as one batch with one proof', async () => {
    await decideHeldBatchRequest('p1', ['a', 'b'], true)
    expect(api.calls[0]!.path).toBe('/v1/admin/projects/p1/held-fixes/decide-batch')
    expect(JSON.parse(api.calls[0]!.init.body!)).toEqual({ items: [{ attemptId: 'a', outcome: 'fine' }, { attemptId: 'b', outcome: 'fine' }], personProof: true })
  })

  it('"Not read yet" keeps undecided rows and the one a link opened', () => {
    const rows = [row({ attemptId: 'a' }), row({ attemptId: 'b', person: 'cleared' }), row({ attemptId: 'c', person: 'needs_fix' })]
    expect(heldRowsShown(rows, 'unread', null).map((r) => r.attemptId)).toEqual(['a'])
    expect(heldRowsShown(rows, 'unread', 'b').map((r) => r.attemptId)).toEqual(['a', 'b'])
    expect(heldRowsShown(rows, 'all', null)).toHaveLength(3)
  })
  it('words and states', () => {
    expect(heldRowState({ person: null })).toBe('needs_you')
    expect(heldRowState({ person: 'cleared' })).toBe('ok')
    expect(heldRowState({ person: 'needs_fix' })).toBe('blocks')
    expect(heldPersonWords({ person: null, pending: true })).toBe('Waiting in a batch: a person decides before it merges')
    expect(heldShipLine({ prNumber: 9, batchPrNumber: null, pending: true })).toBe('Fix #9, not shipped yet')
    expect(riskLine({ high: false, areas: [], highFiles: [] })).toBeNull()
  })
})
