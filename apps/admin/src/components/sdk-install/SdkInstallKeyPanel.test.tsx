/**
 * @vitest-environment jsdom
 */

/**
 * QA bug 31: "Rotate key" revoked EVERY project key (MCP, voice, CI, OAuth) with
 * no confirm. Rotation is now per key, behind a confirm that lists exactly
 * the key being revoked and warns that live apps using it stop reporting.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), invalidateApiCache: vi.fn() }))
vi.mock('../../lib/supabase', () => api)

import { SdkInstallKeyPanel } from './SdkInstallKeyPanel'
import { rotateKeyConfirmCopy, canRotateKey, clientSnippetKey } from '../../lib/projectKeys'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECT = '11111111-1111-4111-8111-111111111111'
const SDK_KEY = {
  id: '22222222-2222-4222-8222-222222222222',
  key_prefix: 'mushi_sdk001',
  label: 'sdk-ingest',
  scopes: ['report:write'],
  is_active: true,
  created_at: '2026-10-01T00:00:00Z',
  last_seen_at: '2026-10-03T00:00:00Z',
}
const MCP_KEY = {
  id: '33333333-3333-4333-8333-333333333333',
  key_prefix: 'mushi_mcp001',
  label: 'MCP · Cursor · 2026-10-01 · read+write',
  scopes: ['mcp:read', 'mcp:write'],
  is_active: true,
  created_at: '2026-10-01T00:00:00Z',
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() })
}

const buttons = () => Array.from(document.body.querySelectorAll('button'))

describe('SdkInstallKeyPanel rotation', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    api.apiFetch.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function mount() {
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: [{ id: PROJECT, api_keys: [SDK_KEY, MCP_KEY] }] } }
      return {
        ok: true,
        data: { id: '44444444-4444-4444-8444-444444444444', key: 'mushi_newkey0000', prefix: 'mushi_newkey', scopes: ['report:write'], label: 'sdk-ingest · rotated', old_key_still_active: false },
      }
    })
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(SdkInstallKeyPanel, { projectId: PROJECT, onRotatedKeyChange: () => {}, onError: () => {} }),
        ),
      )
    })
    await flush()
  }

  // UW-6 (user-walk 2026-12-06): "No key yet" flashed while the key list was still loading.
  it('says "No key yet" only once the key list has loaded', async () => {
    let answer: (v: unknown) => void = () => {}
    api.apiFetch.mockImplementation(() => new Promise((r) => { answer = r }))
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(SdkInstallKeyPanel, { projectId: PROJECT, onRotatedKeyChange: () => {}, onError: () => {} })))
    })
    await flush()
    expect(document.body.textContent).not.toContain('No key yet')
    await act(async () => answer({ ok: true, data: { projects: [{ id: PROJECT, api_keys: [] }] } }))
    await flush()
    expect(document.body.textContent).toContain('No key yet')
  })

  // "Mint SDK key" was jargon, and the card told people to look for
  // "mushi_xxx" (first-time user test, 2026-10-28).
  it('makes a key with a plain-named button and hands it to the snippet', async () => {
    const onRotatedKeyChange = vi.fn()
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: [{ id: PROJECT, api_keys: [SDK_KEY] }] } }
      return { ok: true, data: { id: 'k-new', key: 'mushi_newkey0000', prefix: 'mushi_newkey' } }
    })
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(SdkInstallKeyPanel, { projectId: PROJECT, onRotatedKeyChange, onError: () => {} })))
    })
    await flush()
    expect(buttons().some((b) => /Mint/.test(b.textContent ?? ''))).toBe(false)
    act(() => buttons().find((b) => b.textContent === 'Make a key and fill it in')!.click())
    await flush()
    expect(onRotatedKeyChange).toHaveBeenLastCalledWith('mushi_newkey0000')
    // Re-check 2026-12-01 (R16): every key was named "default". It is "set-up, <day> <month>" now.
    const mint = api.apiFetch.mock.calls.find((c: unknown[]) => (c[1] as { method?: string } | undefined)?.method === 'POST')!
    expect(JSON.parse((mint[1] as { body: string }).body)).toEqual({ scopes: ['report:write'], label: expect.stringMatching(/^set-up, \d{1,2} [A-Z][a-z]{2}$/) })
    expect(document.body.textContent).toMatch(/set-up, \d{1,2} [A-Z][a-z]{2}/)
  })

  // B8 (owner's walk, 2026-12-01): one press on Set up makes the key, fills the code, and moves the steps on.
  it('tells Set up a key was made, so its steps move on with the same press', async () => {
    const onKeyMade = vi.fn()
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: [{ id: PROJECT, api_keys: [] }] } }
      return { ok: true, data: { id: 'k-new', key: 'mushi_newkey0000', prefix: 'mushi_newkey' } }
    })
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(SdkInstallKeyPanel, { projectId: PROJECT, onRotatedKeyChange: () => {}, onError: () => {}, onKeyMade })))
    })
    await flush()
    act(() => buttons().find((b) => b.textContent === 'Make a key and fill it in')!.click())
    await flush()
    expect(onKeyMade).toHaveBeenCalledTimes(1)
  })

  // At 390px the key chip broke one character per line and the legend was a
  // paragraph (fresh-eyes 2026-11-18).
  it('keeps each key chip on one line and the legend behind an (i)', async () => {
    await mount()
    const chips = Array.from(container.querySelectorAll('[data-testid="sdk-key-row"] code'))
    expect(chips).toHaveLength(2)
    for (const c of chips) {
      expect(c.className).toContain('whitespace-nowrap')
      expect(c.className).toContain('truncate')
      expect(c.className).not.toContain('break-all')
    }
    const legend = container.querySelector('[data-testid="sdk-key-legend"]')!
    expect(legend.textContent).not.toContain('Cold: nothing')
  })

  // Round-2 review (2026-11-18): the key used an hour ago read amber "Stale"
  // and three rows each said "Never used".
  it('draws a quiet key grey "Quiet" and groups never-used keys under one heading', async () => {
    const hourAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    const quiet = { ...SDK_KEY, last_seen_at: hourAgo }
    const never = (n: number) => ({ ...SDK_KEY, id: `5555555${n}-5555-4555-8555-555555555555`, key_prefix: `mushi_nev00${n}`, last_seen_at: null })
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: [{ id: PROJECT, api_keys: [never(1), quiet, never(2), never(3)] }] } }
      return { ok: true, data: {} }
    })
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(SdkInstallKeyPanel, { projectId: PROJECT, onRotatedKeyChange: () => {}, onError: () => {} })))
    })
    await flush()
    const quietMark = container.querySelector('[data-key-status="stale"] [data-testid="status-pill"]')!
    expect(quietMark.textContent).toContain('Quiet')
    expect(quietMark.getAttribute('data-status')).toBe('idle')
    expect(container.textContent).not.toContain('Stale')
    const neverMarks = container.querySelectorAll('[data-key-status="never"]')
    expect(neverMarks).toHaveLength(1)
    expect(neverMarks[0].textContent).toContain('Never used · 3')
    expect(container.querySelectorAll('[data-testid="sdk-key-row"]')).toHaveLength(4)
  })

  it('has no project-wide "Rotate key" button, only one Rotate per key', async () => {
    await mount()
    expect(buttons().some((b) => b.textContent === 'Rotate key')).toBe(false)
    expect(buttons().filter((b) => b.textContent === 'Rotate')).toHaveLength(2)
  })

  it('confirms first, lists only the chosen key, then rotates exactly that key', async () => {
    await mount()
    act(() => document.body.querySelector<HTMLButtonElement>('[aria-label="Rotate key mushi_sdk001"]')!.click())
    expect(api.apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/keys/rotate'), expect.anything())
    const details = document.body.querySelector('[data-testid="rotate-key-details"]')!.textContent ?? ''
    expect(details).toContain('mushi_sdk001')
    expect(details).not.toContain('mushi_mcp001')
    expect(document.body.textContent).toContain('stops working')

    act(() => buttons().find((b) => b.textContent === 'Rotate this key')!.click())
    await flush()
    const call = api.apiFetch.mock.calls.find(([p]) => String(p).endsWith('/keys/rotate'))!
    expect(JSON.parse(call[1].body)).toEqual({ keyId: SDK_KEY.id })
  })

  it('fills a rotated SDK key into the snippet', async () => {
    const onRotatedKeyChange = vi.fn()
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: [{ id: PROJECT, api_keys: [SDK_KEY, MCP_KEY] }] } }
      return { ok: true, data: { id: '44444444-4444-4444-8444-444444444444', key: 'mushi_newkey0000', prefix: 'mushi_newkey', scopes: ['report:write'], label: 'sdk-ingest · rotated' } }
    })
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(SdkInstallKeyPanel, { projectId: PROJECT, onRotatedKeyChange, onError: () => {} })))
    })
    await flush()
    act(() => document.body.querySelector<HTMLButtonElement>('[aria-label="Rotate key mushi_sdk001"]')!.click())
    act(() => buttons().find((b) => b.textContent === 'Rotate this key')!.click())
    await flush()
    expect(onRotatedKeyChange).toHaveBeenLastCalledWith('mushi_newkey0000')
  })

  // Trust review 2026-11-30: the snippet ships to every browser, so a rotated
  // mcp:write key must never be filled in, even when the reply omits scopes
  // (rotateProjectKey reads a missing list as report:write).
  it('never fills a rotated MCP key into the snippet', async () => {
    const onRotatedKeyChange = vi.fn()
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: [{ id: PROJECT, api_keys: [SDK_KEY, MCP_KEY] }] } }
      return { ok: true, data: { id: '77777777-7777-4777-8777-777777777777', key: 'mushi_mcpnew0000', prefix: 'mushi_mcpnew', label: 'MCP · rotated' } }
    })
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(SdkInstallKeyPanel, { projectId: PROJECT, onRotatedKeyChange, onError: () => {} })))
    })
    await flush()
    act(() => document.body.querySelector<HTMLButtonElement>('[aria-label="Rotate key mushi_mcp001"]')!.click())
    act(() => buttons().find((b) => b.textContent === 'Rotate this key')!.click())
    await flush()
    const call = api.apiFetch.mock.calls.find(([p]) => String(p).endsWith('/keys/rotate'))!
    expect(JSON.parse(call[1].body)).toEqual({ keyId: MCP_KEY.id })
    expect(onRotatedKeyChange).not.toHaveBeenCalledWith('mushi_mcpnew0000')
    expect(onRotatedKeyChange).toHaveBeenLastCalledWith(null)
  })
})

// Owner 2026-11-18: long-lived apps pile up old e2e/test keys. One action
// revokes the stale ones (unused for over 7 days) behind a confirm that lists
// them, one per-key revoke each; the key the app runs on is never on the list.
describe('SdkInstallKeyPanel stale keys', () => {
  let container: HTMLDivElement
  let root: Root
  const LIVE = { ...SDK_KEY, id: '55555555-5555-4555-8555-555555555555', key_prefix: 'mushi_live01', last_seen_at: new Date().toISOString() }
  const NEVER = { ...SDK_KEY, id: '66666666-6666-4666-8666-666666666666', key_prefix: 'mushi_never1', last_seen_at: null, created_at: '2026-01-01T00:00:00Z' }

  beforeEach(() => {
    api.apiFetch.mockReset()
    api.invalidateApiCache.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('revokes only the stale SDK keys, after a confirm that lists them', async () => {
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: [{ id: PROJECT, api_keys: [LIVE, SDK_KEY, NEVER, MCP_KEY] }] } }
      return { ok: true, data: null }
    })
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(SdkInstallKeyPanel, { projectId: PROJECT, onRotatedKeyChange: () => {}, onError: () => {} })))
    })
    await flush()
    const action = document.body.querySelector<HTMLButtonElement>('[data-testid="revoke-stale-keys"]')!
    expect(action.textContent).toBe('Revoke 2 stale keys')
    // Each key's health is a status pill (2026-11-18): a live key passes, a never-used one is idle.
    const keyStatus = (s: string) => document.body.querySelector(`[data-key-status="${s}"] [data-testid="status-pill"]`)?.getAttribute('data-status')
    expect(keyStatus('healthy')).toBe('passed')
    expect(keyStatus('never')).toBe('idle')
    act(() => action.click())
    // Nothing is revoked before the confirm.
    expect(api.apiFetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
    const list = document.body.querySelector('[aria-label="Keys to revoke"]')!.textContent ?? ''
    expect(list).toContain('mushi_sdk001')
    expect(list).toContain('mushi_never1')
    expect(list).not.toContain('mushi_live01')
    expect(list).not.toContain('mushi_mcp001')

    act(() => buttons().find((b) => b.textContent === 'Revoke 2')!.click())
    await flush()
    const deleted = api.apiFetch.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([p]) => p)
    expect(deleted).toEqual([`/v1/admin/projects/${PROJECT}/keys/${SDK_KEY.id}`, `/v1/admin/projects/${PROJECT}/keys/${NEVER.id}`])
    expect(api.invalidateApiCache).toHaveBeenCalledWith('/v1/admin/projects')
    expect(document.body.querySelector('[data-testid="revoke-stale-keys"]')).toBeNull()
  })
})

describe('projectKeys helpers', () => {
  it('only rows with a real key id can be rotated', () => {
    expect(canRotateKey({ id: SDK_KEY.id })).toBe(true)
    expect(canRotateKey({ id: 'mushi_sdk001' })).toBe(false)
  })

  it('lets only a report:write key into a client snippet', () => {
    expect(clientSnippetKey('mushi_sdk', ['report:write'])).toBe('mushi_sdk')
    expect(clientSnippetKey('mushi_mcp', ['mcp:read', 'mcp:write'])).toBeNull()
    expect(clientSnippetKey('mushi_mix', ['report:write', 'mcp:write'])).toBeNull()
    expect(clientSnippetKey('mushi_ci', ['runner:write'])).toBeNull()
    expect(clientSnippetKey('mushi_unknown', [])).toBeNull()
    expect(clientSnippetKey('mushi_unknown', undefined)).toBeNull()
    expect(clientSnippetKey(null, ['report:write'])).toBeNull()
  })

  it('confirm copy names the key, its access and warns that live apps stop reporting', () => {
    const copy = rotateKeyConfirmCopy(MCP_KEY)
    expect(copy.title).toBe('Rotate key mushi_mcp001…?')
    expect(copy.lines.join(' ')).toContain('mcp:read, mcp:write')
    expect(copy.lines.join(' ')).toContain('never used by an app yet')
    expect(copy.body).toMatch(/bug reports from a live app stop arriving/)
    expect(copy.body).toMatch(/other keys keep working/)
  })
})
