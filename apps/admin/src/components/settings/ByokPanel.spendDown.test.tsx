/**
 * @vitest-environment jsdom
 *
 * Your AI keys → Cursor: removing a key emptied the key list but left the
 * removed key listed under "Spend down expiring credits" and selectable in
 * the "Review changes" key picker, both of which read from their own
 * endpoint. Both refetch when the Cursor key list changes, and a key's spend
 * plan opens from its own ⋯, so it goes with the key (ADR 0147).
 * A Cursor key's usage is its meter line, with no "does not report" note beside it.
 */

import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

function cursorKey(id: string, hint: string) {
  return {
    id,
    provider_slug: 'cursor',
    label: null,
    priority: 0,
    status: 'active',
    key_hint: hint,
    base_url: null,
    test_status: 'ok',
    last_tested_at: '2026-10-03T00:00:00Z',
    last_used_at: null,
    cooldown_until: null,
    created_at: '2026-10-01T00:00:00Z',
    scope: 'project',
  }
}

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  keys: [] as unknown[],
  spendDownKeys: [] as unknown[],
  followupKeys: [] as unknown[],
  credits: [] as unknown[],
  reload: vi.fn(),
  /** Set by the mocked pool hook so `reload()` can re-render the panel. */
  rerender: null as null | (() => void),
  /** What the server now has, applied by `reload()` like the real pool does. */
  afterReload: null as null | (() => void),
}))

vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/useEntitlements', () => ({
  useEntitlements: () => ({ loading: false, has: () => true, planName: 'Studio', projectRole: null, canEditProject: true }),
  isByokLocked: () => false,
}))
// The real pool refetches on reload() and re-renders the panel with what the
// server now has. The mock does the same so the test walks the whole removal
// path instead of re-rendering by hand.
vi.mock('./ByokPoolContext', () => ({
  useByokPool: () => {
    const [, bump] = useState(0)
    mocks.rerender = () => bump((n) => n + 1)
    return {
      data: { keys: mocks.keys, legacyKeys: [] },
      loading: false,
      error: null,
      reload: mocks.reload,
    }
  },
}))

import { ByokPanel } from './ByokPanel'

function button(text: string): HTMLButtonElement {
  const btn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === text,
  )
  if (!btn) throw new Error(`no button "${text}"`)
  return btn
}

/** A key's ⋯ holds everything it can do; opens it and returns the item (ADR 0147). */
async function menuItem(keyId: string, label: string): Promise<HTMLButtonElement> {
  const trigger = document.body.querySelector<HTMLButtonElement>(`[data-testid="byok-menu-${keyId}"]`)
  if (!trigger) throw new Error(`no menu for ${keyId}`)
  await act(async () => trigger.click())
  const item = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((b) => b.textContent?.trim() === label)
  if (!item) throw new Error(`no menu item "${label}"`)
  return item
}
async function pickFromMenu(keyId: string, label: string) {
  const item = await menuItem(keyId, label)
  await act(async () => item.click())
}

function spendDownReads() {
  return mocks.apiFetch.mock.calls.filter(([path]) => path === '/v1/admin/byok/spend-down')
}

function followupReads() {
  return mocks.apiFetch.mock.calls.filter(([path]) => path === '/v1/admin/byok/review-followups')
}

describe('ByokPanel spend-down freshness', () => {
  let container: HTMLDivElement
  let root: Root

  async function render() {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ByokPanel)))
    })
  }

  beforeEach(() => {
    mocks.apiFetch.mockReset()
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/admin/byok/spend-down') {
        return { ok: true, data: { projectId: 'p', keys: mocks.spendDownKeys } }
      }
      if (path === '/v1/admin/byok/review-followups') {
        return {
          ok: true,
          data: {
            available: true,
            organizationId: 'org',
            canManage: true,
            settings: { enabled: false, keyId: null, model: null, dailyLimit: 30 },
            keys: mocks.followupKeys,
          },
        }
      }
      if (path === '/v1/admin/byok/credits') return { ok: true, data: { keys: mocks.credits, spend30d: [], since: '2026-11-05T00:00:00Z' } }
      return { ok: true, data: {} }
    })
    mocks.reload.mockReset()
    mocks.reload.mockImplementation(() => {
      mocks.afterReload?.()
      mocks.rerender?.()
    })
    mocks.afterReload = null
    mocks.rerender = null
    mocks.credits = []
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
  })

  it('re-reads spend-down and the follow-ups key picker after a Cursor key is removed', async () => {
    mocks.keys = [cursorKey('key-1', '…a1b2'), cursorKey('key-2', '…c3d4')]
    mocks.followupKeys = [
      { id: 'key-1', label: null, keyHint: '…a1b2', scope: 'project', appName: 'glot.it', status: 'active' },
      { id: 'key-2', label: null, keyHint: '…c3d4', scope: 'project', appName: 'glot.it', status: 'active' },
    ]
    mocks.spendDownKeys = [
      {
        id: 'key-1',
        label: null,
        keyHint: '…a1b2',
        scope: 'project',
        status: 'active',
        enabled: false,
        creditsExpireAt: null,
        model: null,
        dailyLimit: 10,
        windowDays: 14,
        state: 'off',
        startsAt: null,
        dispatchedToday: 0,
        remainingToday: 0,
        projects: [],
        lastRunAt: null,
        lastSummary: null,
      },
    ]
    await render()
    expect(spendDownReads()).toHaveLength(1)
    expect(followupReads()).toHaveLength(1)
    expect(document.body.textContent).toContain('…a1b2')
    await pickFromMenu('key-1', 'Spend plan…')
    expect(document.body.querySelector('[aria-label="Spend down expiring credits"]')).not.toBeNull()

    // The follow-ups key picker offers the key that is about to be removed.
    await act(async () => button('Change').click())
    expect(document.body.querySelector('option[value="key-1"]')).not.toBeNull()

    // What the server has once the delete lands: the pool's reload() returns
    // one key, and both sections' own endpoints answer without the removed one.
    mocks.afterReload = () => {
      mocks.keys = [cursorKey('key-2', '…c3d4')]
      mocks.spendDownKeys = []
      mocks.followupKeys = [
        { id: 'key-2', label: null, keyHint: '…c3d4', scope: 'project', appName: 'glot.it', status: 'active' },
      ]
    }
    await pickFromMenu('key-1', 'Remove')
    await act(async () => button('Remove key').click())

    expect(mocks.reload).toHaveBeenCalled()
    expect(document.body.textContent).toContain('Key removed.')
    expect(spendDownReads()).toHaveLength(2)
    expect(document.body.querySelector('[aria-label="Spend down expiring credits"]')).toBeNull()
    expect(followupReads()).toHaveLength(2)
    expect(document.body.querySelector('option[value="key-1"]')).toBeNull()
    expect(document.body.querySelector('option[value="key-2"]')).not.toBeNull()
  })
  it("a Cursor key's usage is the meter line alone; other providers keep their balance note", async () => {
    mocks.keys = [{ ...cursorKey('key-1', '…a1b2'), usageMeter: false }, { ...cursorKey('key-9', '…e5f6'), provider_slug: 'openai' }]
    mocks.credits = [
      { id: 'key-1', provider: 'cursor', hint: '…a1b2', openRouter: false, credits: { kind: 'unavailable', reason: 'Cursor does not report remaining usage through the API key.' } },
      { id: 'key-9', provider: 'openai', hint: '…e5f6', openRouter: false, credits: { kind: 'unavailable', reason: 'OpenAI has no API for the remaining balance.' } },
    ]
    await render()
    for (let i = 0; i < 3; i++) await act(async () => { await Promise.resolve() })
    expect(document.body.textContent).toContain('Usage meter: off')
    expect(document.body.textContent).not.toContain('Cursor does not report remaining usage')
    expect(document.body.textContent).toContain('OpenAI has no API for the remaining balance.')
  })
})
