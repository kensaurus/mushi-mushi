/**
 * @vitest-environment jsdom
 *
 * Your AI keys → "Turn off" (suspected-bugs entry 251) took a working key out
 * of rotation in one click. It now asks first; turning a key on does not.
 * "Test" shows a sentence from describeByokTestResult, never a probe code.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const ACTIVE = {
  id: 'key-1',
  provider_slug: 'anthropic',
  label: 'main',
  priority: 0,
  status: 'active',
  key_hint: '…AbCd',
  base_url: null,
  test_status: 'ok',
  last_tested_at: '2026-10-03T00:00:00Z',
  last_used_at: null,
  cooldown_until: null,
  created_at: '2026-10-01T00:00:00Z',
}

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  reload: vi.fn(),
  keys: [] as unknown[],
}))

vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/useEntitlements', () => ({
  useEntitlements: () => ({ loading: false, has: () => true, planName: 'Studio', projectRole: null, canEditProject: true }),
  isByokLocked: () => false,
}))
vi.mock('./ByokPoolContext', () => ({
  useByokPool: () => ({
    data: { keys: mocks.keys, legacyKeys: [] },
    loading: false,
    error: null,
    reload: mocks.reload,
  }),
}))

import { ByokPanel } from './ByokPanel'

function button(text: string): HTMLButtonElement {
  const btn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text)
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

function patches() {
  return mocks.apiFetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
}

describe('ByokPanel turn off', () => {
  let container: HTMLDivElement
  let root: Root

  async function render() {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ByokPanel)))
    })
  }

  beforeEach(() => {
    mocks.apiFetch.mockReset()
    mocks.apiFetch.mockResolvedValue({ ok: true, data: {} })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
  })

  it('asks before turning a working key off', async () => {
    mocks.keys = [ACTIVE]
    await render()
    await pickFromMenu('key-1', 'Turn off')
    expect(patches()).toHaveLength(0)
    expect(document.body.textContent).toContain('Turn off this Anthropic (Claude) key?')
    await act(async () => button('Keep it on').click())
    expect(patches()).toHaveLength(0)

    await pickFromMenu('key-1', 'Turn off')
    await act(async () => button('Turn off key').click())
    expect(patches()).toHaveLength(1)
    expect(JSON.parse(String((patches()[0]![1] as RequestInit).body))).toEqual({ status: 'disabled' })
  })

  it('turns a tested key back on without a dialog', async () => {
    mocks.keys = [{ ...ACTIVE, status: 'disabled' }]
    await render()
    await act(async () => button('Turn on').click())
    expect(patches()).toHaveLength(1)
    expect(document.body.textContent).not.toContain('Turn off this')
  })

  it('shows a sentence when Test is rejected, not the probe code', async () => {
    mocks.keys = [ACTIVE]
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (String(path).endsWith('/test')) {
        return {
          ok: true,
          data: {
            validation: {
              status: 'error_auth',
              detail: 'Provider rejected the credential',
              latencyMs: 12,
            },
          },
        }
      }
      return { ok: true, data: {} }
    })
    await render()
    await pickFromMenu('key-1', 'Test')
    const text = document.body.textContent ?? ''
    expect(text).toContain('Anthropic (Claude) rejected the key. Replace it with a new one.')
    expect(text).toContain("Mushi won't use this key until a test passes.")
    expect(text).not.toContain('error_auth')
    expect(text).not.toContain('Provider rejected the credential')
  })
})
