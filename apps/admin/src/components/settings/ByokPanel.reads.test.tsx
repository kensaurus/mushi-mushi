/**
 * @vitest-environment jsdom
 *
 * Your AI keys read (live walk 2026-12-05): two copies of one OpenAI key each
 * printed "OpenAI has no API for the remaining balance …". The balance line is
 * said once per provider, by the first key that has it; the second copy keeps
 * its own "Same key twice" line.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const NO_BALANCE = 'OpenAI has no API for the remaining balance. Check platform.openai.com → Billing.'

function openaiKey(id: string, scope: 'project' | 'organization', createdAt: string) {
  return {
    id,
    provider_slug: 'openai',
    label: null,
    priority: 0,
    status: 'active',
    key_hint: 'sk-proj-…NYIA',
    key_fingerprint: 'same-key',
    base_url: null,
    test_status: 'ok',
    last_tested_at: '2026-12-05T00:00:00Z',
    last_used_at: null,
    cooldown_until: null,
    created_at: createdAt,
    scope,
  }
}

const mocks = vi.hoisted(() => ({ keys: [] as unknown[], creditKeys: [] as unknown[] }))

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../../lib/useEntitlements', () => ({
  useEntitlements: () => ({ loading: false, has: () => true, planName: 'Studio', projectRole: null, canEditProject: true }),
  isByokLocked: () => false,
}))
vi.mock('./ByokPoolContext', () => ({
  useByokPool: () => ({ data: { keys: mocks.keys, legacyKeys: [] }, loading: false, error: null, reload: vi.fn() }),
}))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path === '/v1/admin/byok/credits' ? { keys: mocks.creditKeys } : null,
    loading: false,
    error: null,
    errorCode: null,
    isValidating: false,
    reload: vi.fn(),
    lastFetchedAt: null,
  }),
}))

import { ByokPanel } from './ByokPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('ByokPanel reads', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('says a provider has no balance API once, not once per copy of the key', async () => {
    mocks.keys = [openaiKey('k-app', 'project', '2026-10-04T00:00:00Z'), openaiKey('k-org', 'organization', '2026-10-28T00:00:00Z')]
    mocks.creditKeys = ['k-app', 'k-org'].map((id) => ({ id, credits: { kind: 'unavailable', reason: NO_BALANCE } }))
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ByokPanel)))
    })
    const text = container.textContent ?? ''
    expect(text.split(NO_BALANCE).length - 1).toBe(1)
  })
})
