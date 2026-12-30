/**
 * @vitest-environment jsdom
 *
 * AI keys as one table (ADR 0147, owner 2026-12-18): what stands where in each situation.
 *   - no keys: one next step over the list of services, no state words and no alert;
 *   - a key that stopped: one alert that names it, with its button, and its service first;
 *   - every action of a key behind its ⋯, at most two visible actions in a row;
 *   - a Cursor key's meter with the stop as its tick, and the stop edited per key;
 *   - a read that failed never shows as $0.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { actionBudgetProblems } from '../../lib/actionBudget'
import { comprehensionProblems } from '../../lib/comprehension'

const HOUR = 3_600_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString()

const key = (id: string, provider: string, over: Record<string, unknown> = {}) => ({
  id,
  provider_slug: provider,
  label: id,
  priority: 0,
  status: 'active',
  key_hint: `…${id}`,
  base_url: null,
  test_status: 'ok',
  last_tested_at: ago(HOUR),
  last_used_at: ago(2 * HOUR),
  cooldown_until: null,
  created_at: '2026-10-01T00:00:00Z',
  scope: 'project',
  addedByMe: true,
  ...over,
})
const cursor = (id: string, first: number, other: number, over: Record<string, unknown> = {}) =>
  key(id, 'cursor', {
    usageMeter: true,
    usageCapFirst: 97,
    usageCapOther: 98,
    usage: { at: ago(60_000), first, other, total: null, resetAt: ahead(3 * 24 * HOUR), onDemand: null },
    ...over,
  })

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  keys: [] as unknown[],
  credits: null as unknown,
  creditsError: null as string | null,
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/useEntitlements', () => ({
  useEntitlements: () => ({ loading: false, has: () => true, planName: 'Studio', projectRole: null, canEditProject: true }),
  isByokLocked: () => false,
}))
vi.mock('./ByokPoolContext', () => ({
  useByokPool: () => ({ data: { keys: mocks.keys, legacyKeys: [], sharing: null, universal: null }, loading: false, error: null, reload: vi.fn() }),
}))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path === '/v1/admin/byok/credits' ? mocks.credits : path === '/v1/admin/byok/ai-privacy' ? { openRouterPrivacy: 'off' } : null,
    loading: false,
    error: path === '/v1/admin/byok/credits' ? mocks.creditsError : null,
    reload: vi.fn(),
  }),
}))

import { ByokPanel } from './ByokPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`)
const all = (id: string) => [...host.querySelectorAll(`[data-testid="${id}"]`)]
const row = (id: string) => host.querySelector(`[data-key-id="${id}"]`)!
const render = () => act(async () => root.render(createElement(MemoryRouter, null, createElement(ByokPanel))))

beforeEach(() => {
  mocks.apiFetch.mockReset()
  mocks.apiFetch.mockResolvedValue({ ok: true, data: {} })
  mocks.keys = []
  mocks.credits = { keys: [], spend30d: [{ provider: 'openai', calls: 979, costUsd: 5.52, inputTokens: 1, outputTokens: 1, byokCalls: 979 }], since: '' }
  mocks.creditsError = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('AI keys table', () => {
  it('with no key yet: one next step, every service to pick from, and no alert', async () => {
    await render()
    expect(q('byok-first-key')!.textContent).toContain('Add your first key')
    expect(all('byok-add-key')).toHaveLength(1)
    expect(all('byok-empty-row')).toHaveLength(7)
    expect(q('byok-alert')).toBeNull()
    expect(q('byok-keys')!.textContent).not.toContain('Not connected')
    await act(async () => (q('byok-add-key') as HTMLButtonElement).click())
    expect(q('byok-add-form')!.querySelector('select')!.options).toHaveLength(7)
  })

  it('a used-up key leads: one alert with its button, and its service first', async () => {
    mocks.keys = [
      key('main', 'openai'),
      cursor('kensaurus', 100, 100, { exhausted_until: ahead(2 * 24 * HOUR) }),
      cursor('kenji', 89, 82, { priority: 1 }),
    ]
    await render()
    expect(all('byok-alert')).toHaveLength(1)
    // The year stands there when the day is in another one (first seen on 30 December).
    expect(q('byok-alert')!.textContent).toMatch(/Cursor, kensaurus is used up until \d+ \w+(?: \d{4})? ?Another key takes over meanwhile\./)
    expect(q('byok-alert')!.querySelector('button')!.textContent).toContain('Add a backup key')
    expect(host.querySelector('tbody')!.id).toBe('key-cursor')
    expect(row('kensaurus').textContent).toContain('Used up')
    // The alert's action is not repeated in the row it is about.
    expect(row('kensaurus').textContent).not.toContain('Add backup key')
    await act(async () => q('byok-alert')!.querySelector('button')!.click())
    expect(host.querySelector('#key-cursor [data-testid="byok-add-form"]')).not.toBeNull()
  })

  it('keys of one service sit together, and its 30 days are said once', async () => {
    mocks.keys = [key('b', 'openai', { priority: 1 }), key('x', 'openrouter'), key('a', 'openai')]
    await render()
    const ids = [...host.querySelectorAll('#key-openai [data-testid="byok-key-row"]')].map((r) => r.getAttribute('data-key-id'))
    expect(ids).toEqual(['a', 'b'])
    expect(row('a').textContent).toContain('$5.52')
    expect(row('b').textContent).toContain('Counted above')
    expect(row('b').textContent).not.toContain('$5.52')
  })

  it('a 30-day read that failed says so, never $0.00', async () => {
    mocks.keys = [key('a', 'openai')]
    mocks.credits = null
    mocks.creditsError = 'Network error'
    await render()
    expect(row('a').textContent).toContain('Could not be read')
    expect(row('a').textContent).not.toContain('$0')
  })

  it("a Cursor key's meter: a bar per pool, the stop as its tick, one line of numbers", async () => {
    mocks.keys = [cursor('kenji', 89.4, 82)]
    await render()
    expect(row('kenji').textContent).toMatch(/89% Cursor, 82% others, resets \d+ \w+/)
    const ticks = [...row('kenji').querySelectorAll<HTMLElement>('[role="img"] span:last-child')].map((s) => s.style.left)
    expect(ticks).toHaveLength(2)
    expect(ticks[0]).toContain('97%')
    expect(ticks[1]).toContain('98%')
    // Both pools at the same percent are one bar and one number.
    mocks.keys = [cursor('kensaurus', 100, 100)]
    await render()
    expect(row('kensaurus').textContent).toMatch(/100% used, resets/)
    expect(row('kensaurus').querySelectorAll('[role="img"]')).toHaveLength(1)
  })

  it('where a Cursor key stops is saved for that key alone', async () => {
    mocks.keys = [cursor('kenji', 10, 10), cursor('suzu', 20, 20, { priority: 1 })]
    await render()
    const caps = q('byok-cursor-caps')!
    expect(caps.querySelectorAll('li')).toHaveLength(2)
    expect(caps.textContent).not.toContain('Save')
    const input = caps.querySelector<HTMLInputElement>('[data-key-id="suzu"] input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '80')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => caps.querySelector<HTMLButtonElement>('[data-testid="byok-cursor-usage-caps-save"]')!.click())
    const puts = mocks.apiFetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
    expect(puts.map(([url, init]) => [url, JSON.parse(String((init as RequestInit).body))])).toEqual([
      ['/v1/admin/byok/keys/suzu/usage-meter', { capFirst: 80, capOther: 98 }],
    ])
  })

  it('every action a key had is in its ⋯', async () => {
    mocks.keys = [cursor('kenji', 10, 10)]
    await render()
    await act(async () => (q('byok-menu-kenji') as HTMLButtonElement).click())
    const items = [...host.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)
    expect(items).toEqual(['Test', 'Details', 'Add another key', 'Stop reading its usage', 'Where it stops…', 'Add expiry date…', 'Turn off', 'Remove'])
  })

  it('reads once, and a row keeps to two visible actions', async () => {
    mocks.keys = [
      key('old', 'anthropic', { test_status: 'error_auth' }),
      key('new', 'openai', { test_status: null }),
      key('copy', 'firecrawl', { key_hint: '…same' }),
      key('copy2', 'firecrawl', { key_hint: '…same', created_at: '2026-11-01T00:00:00Z' }),
      cursor('kenji', 10, 10, { repoReach: { checkedAt: ago(HOUR), reachable: [], unreachable: ['a/b'], error: null } }),
    ]
    await render()
    expect(q('byok-alert')!.textContent).toContain('Anthropic, old was rejected by the provider')
    expect(row('copy2').textContent).toContain('Same key twice')
    expect(row('kenji').textContent).toContain("Can't reach 1 repo")
    expect(actionBudgetProblems(host)).toEqual([])
    expect(comprehensionProblems(host)).toEqual([])
  })
})
