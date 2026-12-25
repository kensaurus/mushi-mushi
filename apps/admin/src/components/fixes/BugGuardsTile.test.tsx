/**
 * @vitest-environment jsdom
 *
 * Bug guards on the Fixes page and the report page (ADR 0129): the "X of Y" line, lax and
 * removed guards, the policy that needs a reason, and the report line's "Feature removed".
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardLine, guardsHeadline, type GuardRow, type GuardsResponse } from '../../lib/bugGuards'

const state = vi.hoisted(() => ({ data: null as unknown, calls: [] as Array<{ path: string; body: unknown }> }))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: state.data, reload: () => {}, loading: false, error: null }) }))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, opts: { body?: string } = {}) => {
    state.calls.push({ path, body: opts.body ? JSON.parse(opts.body) : null })
    return { ok: true, data: {} }
  },
}))
// The report line offers "Feature removed" to an owner or admin of the bug's app (BugGuardLine.test.tsx).
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner' }) }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => P }))

import { BugGuardsTile } from './BugGuardsTile'
import { BugGuardLine } from '../report-detail/BugGuardLine'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const P = '3000000c-0000-4000-8000-000000000000'
const row = (over: Partial<GuardRow> = {}): GuardRow => ({
  id: 'g1', reportId: 'r1', reportTitle: 'Draft lost when the sheet closes', repo: 'acme/web', testPath: 'src/draft.test.ts',
  state: 'active', reasonChecked: true, source: 'ci_verify', proofHeadSha: 'bbbbbbb2c', retiredReason: null, retiredAt: null, laxAt: null, createdAt: '2026-12-01T00:00:00Z', ...over,
})
const summary = (): GuardsResponse => ({
  projectId: P,
  coverage: { shipped: 5, guarded: 3, byAssertion: 2, exitCodeOnly: 1, unguarded: 2, lax: 1, retired: 1 },
  lax: [row({ id: 'g2', state: 'lax_suspect' })],
  removed: [row({ id: 'g3', state: 'retired', retiredReason: 'Feature removed: old checkout' })],
  days: 90,
  policy: 'warn',
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.data = null
  state.calls = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function show(el: ReturnType<typeof createElement>) {
  await act(async () => {
    root.render(el)
  })
}
/** Type into a React-controlled field the way a person does. */
async function typeInto(el: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) as HTMLButtonElement | undefined
async function click(el: HTMLElement) {
  await act(async () => {
    el.click()
  })
}

describe('words', () => {
  it('headline and report line', () => {
    expect(guardsHeadline(summary().coverage, 90)).toBe('3 of 5 fixed bugs in 90 days are guarded by a test.')
    expect(guardsHeadline({ ...summary().coverage, shipped: 0, guarded: 0 }, 90)).toContain('No fix shipped')
    expect(guardLine(row())).toBe('Guarded by src/draft.test.ts, proven by an assertion on bbbbbbb.')
    expect(guardLine(row({ state: 'lax_suspect', reasonChecked: false }))).toContain('may no longer catch the bug')
    expect(guardLine(row({ state: 'retired', retiredReason: 'gone' }))).toBe('Was guarded by src/draft.test.ts. Removed: gone.')
  })
})

describe('BugGuardsTile', () => {
  it('shows X of Y, the breakdown, lax and removed guards', async () => {
    state.data = summary()
    await show(createElement(BugGuardsTile, { projectId: P }))
    const text = host.textContent ?? ''
    expect(text).toContain('3 of 5 fixed bugs in 90 days are guarded by a test.')
    expect(text).toContain('2 proven by an assertion · 1 by exit code only · 2 with no test')
    expect(text).toContain('1 guard to look at again')
    expect(text).toContain('Feature removed: old checkout')
  })

  it('a policy change needs a reason before Save is enabled, then sends both', async () => {
    state.data = summary()
    await show(createElement(BugGuardsTile, { projectId: P }))
    await typeInto(host.querySelector('#guard-policy') as HTMLSelectElement, 'require')
    expect(button('Save')!.disabled).toBe(true)
    await typeInto(host.querySelector('input[aria-label="Why you change it"]') as HTMLInputElement, 'every fix needs a test')
    expect(button('Save')!.disabled).toBe(false)
    await click(button('Save')!)
    expect(state.calls).toEqual([{ path: `/v1/admin/projects/${P}/guards/policy`, body: { policy: 'require', reason: 'every fix needs a test' } }])
  })

  it('renders nothing without data, or with an answer of another shape', async () => {
    await show(createElement(BugGuardsTile, { projectId: P }))
    expect(host.textContent).toBe('')
    state.data = { fixes: [] }
    await show(createElement(BugGuardsTile, { projectId: P }))
    expect(host.textContent).toBe('')
  })
})

describe('BugGuardLine', () => {
  it('"Feature removed" asks what was removed, then retires with featureRemoved', async () => {
    state.data = { guards: [row()] }
    await show(createElement(BugGuardLine, { projectId: P, reportId: 'r1' }))
    expect(host.textContent).toContain('Guarded by src/draft.test.ts, proven by an assertion on bbbbbbb.')
    await click(button('Feature removed')!)
    expect(button('Remove the guard')!.disabled).toBe(true)
    await typeInto(host.querySelector('input[aria-label="What was removed"]') as HTMLInputElement, 'the old sheet')
    await click(button('Remove the guard')!)
    expect(state.calls).toEqual([{ path: `/v1/admin/projects/${P}/guards/g1/retire`, body: { reason: 'the old sheet', featureRemoved: true } }])
  })

  it('shows nothing for a report with no guard', async () => {
    state.data = { guards: [] }
    await show(createElement(BugGuardLine, { projectId: P, reportId: 'r1' }))
    expect(host.textContent).toBe('')
  })
})
