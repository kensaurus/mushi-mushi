/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/McpPage.test.tsx
 * PURPOSE: What Editor agents does, apart from how it looks: whether an editor is connected, its first action,
 *          the key it makes and shows once, and the connection test. A key never leaves the page it was made on.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_MCP_STATS, type McpKeyRow, type McpStats } from '../components/mcp/types'

const P = '1000000f-0000-4000-8000-000000000000'
const mocks = vi.hoisted(() => ({
  project: null as string | null,
  answers: {} as Record<string, unknown>,
  error: null as string | null,
  loading: false,
  role: 'owner',
  reload: vi.fn(),
  copied: vi.fn(async (_text: string) => undefined),
  sent: vi.fn(async (_path: string, _init?: { method?: string; body?: string }): Promise<unknown> => ({ ok: true, data: {} })),
}))

vi.mock('../lib/supabase', async (orig) => ({ ...(await orig<Record<string, unknown>>()), apiFetch: mocks.sent }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path ? (mocks.answers[path.split('?')[0]!] ?? null) : null,
    loading: mocks.loading, error: mocks.error, errorCode: null, reload: () => mocks.reload(path), lastFetchedAt: null, isValidating: false,
  }),
}))
vi.mock('../components/ProjectSwitcher', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useActiveProjectId: () => mocks.project }))
vi.mock('../lib/useSetupStatus', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useSetupStatus: () => ({ activeProject: { project_name: 'Shop' } }) }))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ has: () => true, planName: 'Studio', loading: false, projectRole: mocks.role, canEditProject: mocks.role !== 'viewer', error: null }),
}))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }), useRealtime: () => undefined }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, strip, children }: { title: string; strip?: ReactNode; children?: ReactNode }) => createElement('div', null, title, strip, children) }))

import { McpPage } from './McpPage'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
const key = (id: string, over: Partial<McpKeyRow> = {}): McpKeyRow => ({ id, key_prefix: `mushi_${id}`, created_at: ago(900), is_active: true, revoked: false, scopes: ['mcp:read'], label: id, last_seen_at: null, ...over })

let host: HTMLDivElement
let root: Root
let at = ''
const Where = () => {
  const l = useLocation()
  at = l.pathname + l.search
  return null
}

function answer(over: Partial<McpStats> = {}, keys: McpKeyRow[] = []) {
  mocks.answers = {
    '/v1/admin/mcp/stats': { ...EMPTY_MCP_STATS, hasAnyProject: true, projectId: P, projectName: 'Shop', toolCount: 40, coreToolCount: 12, resourceCount: 3, promptCount: 2, topPriority: 'no_mcp_key', ...over },
    '/v1/admin/projects': { projects: [{ id: P, name: 'Shop', can_manage: true, api_keys: keys }] },
    '/v1/admin/mcp/account-keys': { keys: [] },
    '/v1/admin/mcp/connections': { connections: [] },
  }
}
const connected: Partial<McpStats> = { activeKeyCount: 1, mcpReadKeyCount: 1, connectedKeyCount: 1, lastSeenAt: ago(2), topPriority: 'healthy' }

async function render(url = '/mcp') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ToastProvider, null, createElement(McpPage), createElement(Where))))
  })
}
const named = (name: string) => [...host.querySelectorAll<HTMLElement>('button, a')].filter((b) => (b.textContent ?? '').trim() === name)
async function press(name: string) {
  expect(named(name), `no control "${name}"`).not.toHaveLength(0)
  await act(async () => named(name)[0]!.click())
}
const writes = () => mocks.sent.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET').map(([path, init]) => [init!.method, path, init!.body ? JSON.parse(init!.body) : null])

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: mocks.copied } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.assign(mocks, { project: P, error: null, loading: false, role: 'owner' })
  mocks.reload.mockClear()
  mocks.copied.mockReset()
  mocks.copied.mockResolvedValue(undefined)
  mocks.sent.mockReset()
  mocks.sent.mockResolvedValue({ ok: true, data: {} })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Editor agents: is my editor connected?', () => {
  it('names the editor that called and when, and never a key that only sends bug reports', async () => {
    answer(connected, [key('Desk editor', { last_seen_at: ago(2) }), key('App key', { scopes: ['report:write'], last_seen_at: ago(1) })])
    await render()
    expect(host.textContent).toContain('1 editor connected, last call 2 hours ago')
    expect(host.textContent).toContain('Desk editor')
    expect(host.textContent).not.toContain('App key')
  })

  it('a call of ten days ago is not a connection, even when the server still counts it', async () => {
    answer({ ...connected, lastSeenAt: ago(240) }, [key('Desk editor', { last_seen_at: ago(240) })])
    await render()
    expect(host.textContent).toContain('No editor has called in the last 7 days')
    expect(host.textContent).not.toContain('1 editor connected')
  })

  it('says when the editor talks to another address, and leads to the block to copy', async () => {
    answer({ ...connected, endpointMismatch: true, topPriority: 'endpoint_mismatch', lastSeenEndpointHost: 'old.test', expectedEndpointHost: 'new.test' })
    await render()
    expect(host.textContent).toContain('Your editor last called old.test, not new.test.')
  })

  it('a key made and not used yet is said as that, not as a fault', async () => {
    answer({ activeKeyCount: 1, mcpReadKeyCount: 1, neverConnectedCount: 1, topPriority: 'never_connected' }, [key('Desk editor')])
    await render()
    expect(host.textContent).toContain('1 editor key made, not used yet')
  })

  it('leads to Connect first, whatever else it says', async () => {
    answer()
    await render()
    expect(host.querySelector('[data-testid="mcp-connect-editor-link"]')?.getAttribute('href')).toBe('/connect')
  })
})

describe('Editor agents: the key made here', () => {
  it('makes a key that can only read, for this app, copies it and shows it on Setup', async () => {
    answer()
    mocks.sent.mockResolvedValue({ ok: true, data: { key: 'made-up-key-1', prefix: 'made' } })
    await render('/mcp?tab=setup')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="mcp-status-mint"]')!.click())
    expect(writes()).toEqual([['POST', `/v1/admin/projects/${P}/keys`, { scopes: ['mcp:read'] }]])
    expect(mocks.copied).toHaveBeenCalledWith('made-up-key-1')
    expect(host.textContent).toContain('made-up-key-1')
    expect(at).toBe('/mcp?tab=setup')
    // Another app is opened: the key is not shown under its name.
    mocks.project = '2000000f-0000-4000-8000-000000000000'
    await render('/mcp?tab=setup')
    expect(host.textContent).not.toContain('made-up-key-1')
  })

  it('shows no key when the server refuses', async () => {
    answer()
    mocks.sent.mockResolvedValue({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can make keys.' } })
    await render('/mcp?tab=setup')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="mcp-status-mint"]')!.click())
    expect(mocks.copied).not.toHaveBeenCalled()
    expect(mocks.reload).not.toHaveBeenCalled()
  })
})

describe('Editor agents: the connection test', () => {
  const run = async () => {
    await render('/mcp?tab=setup')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="mcp-test-connection"]')!.click())
    return host.querySelector('[data-testid="mcp-connection-result"]')?.textContent ?? ''
  }

  it.each([
    ['all tools answered', { ok: true, data: { tool_count: 40, expected: 40, healthy: true } }, 'answered with 40 tools', false],
    ['some are missing', { ok: true, data: { tool_count: 9, expected: 40, healthy: false } }, 'Only 9 of 40 tools answered', true],
    ['no answer', { ok: false, error: { code: 'MCP_PROBE_FAILED', message: 'x' } }, 'did not answer the test', true],
  ])('%s', async (_what, reply, words, failed) => {
    answer()
    mocks.sent.mockResolvedValue(reply)
    const said = await run()
    expect(said).toContain(words)
    expect(said.includes('mushi doctor')).toBe(failed)
    expect(host.querySelector('[data-testid="mcp-test-connection"]')?.textContent).toBe('Re-test')
  })
})

describe('Editor agents: its parts', () => {
  it('opens the part and the list a link names, and keeps the rest of the address', async () => {
    answer()
    await render('/mcp?project=p')
    await press('Setup')
    expect(at).toBe('/mcp?project=p&tab=setup')
    await press('Summary')
    expect(at).toBe('/mcp?project=p')
    await act(async () => root.render(null))
    await render('/mcp?tab=catalog&catalog=prompts')
    const chosen = [...host.querySelectorAll('[aria-selected="true"], [aria-pressed="true"]')].map((b) => b.textContent)
    expect(chosen).toEqual(['Catalog40', 'Prompts2'])
  })

  it('without an app it says so and offers no key', async () => {
    mocks.project = null
    answer()
    await render('/mcp?tab=setup')
    expect(host.querySelector('[data-testid="no-app-state"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="mcp-status-mint"]')).toBeNull()
  })

  it('a failed read has a way to try again, and claims nothing about the editor', async () => {
    answer()
    mocks.answers = {}
    mocks.error = 'No connection'
    await render()
    expect(host.textContent).not.toContain('No editor')
    const retry = [...host.querySelectorAll('button')].find((b) => /try again|retry/i.test(b.textContent ?? ''))!
    await act(async () => retry.click())
    expect(mocks.reload).toHaveBeenCalledWith('/v1/admin/mcp/stats')
  })
})
