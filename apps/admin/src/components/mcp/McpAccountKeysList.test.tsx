/**
 * Account keys have no project, so no project's Keys page lists them: this
 * list shows them and revokes one (ADR 0026).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))
const apiFetch = vi.fn()
vi.mock('../../lib/supabase', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }))
const reload = vi.fn()
const page = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: page.data, loading: false, error: null, reload }),
}))

import { McpAccountKeysList, accountKeyExpiry, accountKeyReach, reauthNotice } from './McpAccountKeysList'

const KEYS = [
  { id: 'k1', prefix: 'mushi_aaaaaa', label: 'mcp-oauth-account', scopes: ['mcp:read', 'mcp:write'], created_at: '2026-10-12T00:00:00Z', last_seen_at: null, all_projects: true, projects: [] },
  { id: 'k2', prefix: 'mushi_bbbbbb', label: 'mcp-oauth-selected', scopes: ['mcp:read'], created_at: '2026-10-12T00:00:00Z', last_seen_at: null, all_projects: false, projects: [{ id: 'p1', name: 'glot.it' }, { id: 'p2', name: 'yen-yen' }] },
]

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  apiFetch.mockReset()
  reload.mockReset()
  toast.success.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('accountKeyReach', () => {
  it('says what a key reaches', () => {
    expect(accountKeyReach(KEYS[0])).toMatch(/All your projects/)
    expect(accountKeyReach(KEYS[1])).toBe('glot.it, yen-yen')
    expect(accountKeyReach({ all_projects: false, projects: [] })).toMatch(/No projects/)
  })
})

describe('McpAccountKeysList', () => {
  it('lists each account key with what it reaches', () => {
    page.data = { keys: KEYS }
    act(() => root.render(createElement(McpAccountKeysList)))
    const text = host.textContent ?? ''
    expect(text).toContain('mcp-oauth-account')
    expect(text).toContain('All your projects')
    expect(text).toContain('glot.it, yen-yen')
  })

  it('revokes a key after confirmation and reloads the list', async () => {
    page.data = { keys: KEYS }
    apiFetch.mockResolvedValue({ ok: true, data: { revoked: 1 } })
    act(() => root.render(createElement(McpAccountKeysList)))
    const revoke = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.includes('mushi_bbbbbb'))!
    act(() => revoke.click())
    const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Revoke' && !b.getAttribute('aria-label'))!
    await act(async () => { confirm.click() })
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/mcp/account-keys/k2', { method: 'DELETE' })
    expect(toast.success).toHaveBeenCalled()
    expect(reload).toHaveBeenCalled()
  })

  it('explains the empty state', () => {
    page.data = { keys: [] }
    act(() => root.render(createElement(McpAccountKeysList)))
    expect(host.querySelector('[data-testid="mcp-account-keys-empty"]')).not.toBeNull()
  })
})

describe('sign-in again after the token change (ADR 0097)', () => {
  const NOW = Date.parse('2026-12-02T08:00:00Z')

  it('names the date older connections need one more sign-in', () => {
    const text = reauthNotice('2027-01-01T08:00:00Z')!
    expect(text).toMatch(/^Editor connections made before .+ need one sign-in again by .+\./)
    expect(text).toContain('/mcp')
    expect(reauthNotice(null)).toBeNull()
    expect(reauthNotice('not a date')).toBeNull()
  })

  it('a connection renews itself, ends on a date, or has ended', () => {
    const at = (iso: string, renews?: boolean | null) => accountKeyExpiry({ expires_at: iso, renews }, NOW)
    expect(at('2027-01-01T08:00:00Z', false)?.note).toMatch(/^Sign in again from your editor by /)
    expect(at('2026-12-02T08:50:00Z', true)?.chip).toBe('Renews itself')
    // Idle for a week: the hourly key is over, the connection is not.
    expect(at('2026-11-25T08:00:00Z', true)?.chip).toBe('Renews itself')
    expect(at('2026-11-25T08:00:00Z', false)).toEqual({ chip: expect.stringMatching(/^Ended 25 Nov/), note: expect.stringMatching(/^Ended 25 Nov.*\. Sign in again from your editor$/) })
    // The server could not say: never "ended", never "renews itself".
    expect(at('2026-11-25T08:00:00Z', null)).toBeNull()
    expect(at('2026-12-02T08:50:00Z')).toBeNull()
    expect(accountKeyExpiry({ expires_at: null }, NOW)).toBeNull()
  })

  // P4 walk (2026-12-04): a local worker's key read "Sign in again from your editor".
  it('a worker key says when it stops and where to make a new one, never "sign in from your editor"', () => {
    const note = accountKeyExpiry({ expires_at: '2027-03-04T09:38:59Z', scopes: ['worker:run'] }, NOW)!.note
    expect(note).toMatch(/^Stops working .+; make a new one in Fix progress › Workers$/)
    expect(note).not.toMatch(/editor/)
    expect(accountKeyExpiry({ expires_at: '2026-12-01T09:38:59Z', scopes: ['worker:run'], renews: false }, NOW)!.chip).toMatch(/^Ended 1 Dec/)
  })

  it('shows the notice on the page when the API returns reauth_by', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    onTestFinished(() => void vi.useRealTimers())
    page.data = { keys: [{ ...KEYS[0], expires_at: '2027-01-01T08:00:00Z', renews: false }], reauth_by: '2027-01-01T08:00:00Z' }
    act(() => root.render(createElement(McpAccountKeysList)))
    expect(host.querySelector('[data-testid="mcp-reauth-notice"]')?.textContent).toMatch(/need one sign-in again by/)
    expect(host.querySelector('[data-testid="mcp-account-key-expiry"]')?.textContent).toMatch(/Sign in again from your editor/)
  })

  it('shows no notice when nothing needs a sign-in', () => {
    page.data = { keys: KEYS }
    act(() => root.render(createElement(McpAccountKeysList)))
    expect(host.querySelector('[data-testid="mcp-reauth-notice"]')).toBeNull()
  })
})
