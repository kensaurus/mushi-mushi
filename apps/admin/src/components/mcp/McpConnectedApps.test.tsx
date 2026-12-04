/**
 * Connected apps: each MCP client the user signed in, one Remove each. Remove
 * asks once, calls DELETE, and the toast says what stopped and whether the
 * app's sign-in stays for other people.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))
const apiFetch = vi.fn()
vi.mock('../../lib/supabase', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }))
const reload = vi.fn()
const page = vi.hoisted(() => ({ data: null as unknown, loading: false, path: '' }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string) => {
    page.path = path
    return { data: page.data, loading: page.loading, error: null, reload }
  },
}))

import { McpConnectedApps, connectionReach, connectionRemovedToast } from './McpConnectedApps'

const ROWS = [
  {
    client_id: 'c-claude',
    name: 'Claude',
    host: 'claude.ai',
    can_write: false,
    all_projects: false,
    projects: [{ id: 'p1', name: 'glot.it' }],
    keys: [{ id: 'k1', prefix: 'mushi_aaaaaa', label: 'mcp-oauth' }],
    connected_at: '2026-12-01T00:00:00Z',
    last_used_at: '2026-12-03T00:00:00Z',
  },
  {
    client_id: 'c-cursor',
    name: 'Cursor',
    host: null,
    can_write: true,
    all_projects: true,
    projects: [],
    keys: [{ id: 'k2', prefix: 'mushi_bbbbbb', label: 'mcp-oauth-account' }, { id: 'k3', prefix: 'mushi_cccccc', label: 'mcp-oauth' }],
    connected_at: '2026-11-01T00:00:00Z',
    last_used_at: null,
  },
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
  toast.error.mockReset()
  page.loading = false
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const removeButton = (name: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `Remove ${name}`)!
const confirmButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Remove' && !b.getAttribute('aria-label'))!

describe('connectionReach / connectionRemovedToast', () => {
  it('says what a connection reaches', () => {
    expect(connectionReach(ROWS[0])).toBe('glot.it')
    expect(connectionReach(ROWS[1])).toBe('All your projects')
    expect(connectionReach({ all_projects: false, projects: [] })).toMatch(/No projects/)
  })

  it('says whether the sign-in was deleted or stays for other people', () => {
    expect(connectionRemovedToast({ name: 'Cursor', removed_keys: 2, registration_deleted: true, shared: false })).toEqual({
      title: 'Removed Cursor',
      body: 'Its 2 keys stopped working and its sign-in was deleted. Sign in from the app to connect it again.',
    })
    const shared = connectionRemovedToast({ name: 'Cursor', removed_keys: 1, registration_deleted: false, shared: true })
    expect(shared.title).toBe('Removed your access to Cursor')
    expect(shared.body).toMatch(/Its 1 key stopped working for you\. Other people use this app's sign-in, so it stays for them\./)
    expect(connectionRemovedToast({ name: 'Claude', removed_keys: 1, registration_deleted: false, shared: false }).body).toBe(
      'Its 1 key stopped working. Sign in from the app to connect it again.',
    )
  })
})

describe('McpConnectedApps', () => {
  it('lists each app with what it reaches, its access and last use', () => {
    page.data = { connections: ROWS }
    act(() => root.render(createElement(McpConnectedApps)))
    const text = host.textContent ?? ''
    expect(page.path).toBe('/v1/admin/mcp/connections')
    expect(text).toContain('Claude')
    expect(text).toContain('from claude.ai')
    expect(text).toContain('glot.it · read only · last used')
    expect(text).toContain('All your projects · can read and make changes · not used yet')
  })

  it('Remove asks once, deletes, shows the result and refreshes the lists', async () => {
    page.data = { connections: ROWS }
    const onRemoved = vi.fn()
    apiFetch.mockResolvedValue({ ok: true, data: { name: 'Cursor', removed_keys: 2, registration_deleted: false, shared: true } })
    act(() => root.render(createElement(McpConnectedApps, { onRemoved })))
    act(() => removeButton('Cursor').click())
    expect(apiFetch).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Remove Cursor?')
    await act(async () => { confirmButton().click() })
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/mcp/connections/c-cursor', { method: 'DELETE' })
    expect(toast.success).toHaveBeenCalledWith('Removed your access to Cursor', expect.stringContaining('stays for them'))
    expect(onRemoved).toHaveBeenCalled()
    expect(reload).toHaveBeenCalled()
  })

  it('a failed Remove says so and keeps the other lists as they are', async () => {
    page.data = { connections: ROWS }
    const onRemoved = vi.fn()
    apiFetch.mockResolvedValue({ ok: false, error: { message: 'This app is already removed. Refresh the list.' } })
    act(() => root.render(createElement(McpConnectedApps, { onRemoved })))
    act(() => removeButton('Claude').click())
    await act(async () => { confirmButton().click() })
    expect(toast.error).toHaveBeenCalledWith('Could not remove Claude', 'This app is already removed. Refresh the list.')
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('explains the empty state on the MCP page', () => {
    page.data = { connections: [] }
    act(() => root.render(createElement(McpConnectedApps)))
    expect(host.querySelector('[data-testid="mcp-connected-apps-empty"]')).not.toBeNull()
  })

  it("on an app's Keys section: asks for that app only, and shows nothing while loading or empty", () => {
    page.data = { connections: [] }
    act(() => root.render(createElement(McpConnectedApps, { projectId: 'p 1' })))
    expect(page.path).toBe('/v1/admin/mcp/connections?project_id=p%201')
    expect(host.textContent).toBe('')
    page.loading = true
    act(() => root.render(createElement(McpConnectedApps, { projectId: 'p1' })))
    expect(host.textContent).toBe('')
    page.loading = false
    page.data = { connections: [ROWS[0]] }
    act(() => root.render(createElement(McpConnectedApps, { projectId: 'p1' })))
    expect(host.querySelector('[data-testid="mcp-connected-apps-for-app"]')?.textContent).toContain('Claude')
  })
})
