/**
 * The MCP consent page offers one project, a picked set, or one connection for
 * all projects (ADR 0026), and posts the matching approve body. It starts on
 * the app open in the console, read only (G18).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetch = vi.fn()
vi.mock('../lib/supabase', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: { user: { email: 'sam@acme.example' } } }) }))

import { MCP_AUTH_NO_REQUEST, McpAuthPage } from './McpAuthPage'
import { comprehensionProblems } from '../lib/comprehension'
import { ACTIVE_PROJECT_STORAGE_KEY } from '../lib/activeProject'

const TXN = '2000000a-0000-4000-8000-000000000000'
// Real-looking ids: the console only trusts a stored app id that is a UUID.
const P1 = '1000000a-0000-4000-8000-000000000001'
const P2 = '1000000a-0000-4000-8000-000000000002'
const P3 = '1000000a-0000-4000-8000-000000000003'
const PROJECTS = [
  { id: P1, name: 'glot.it', can_manage: true, organization_role: 'owner' },
  { id: P2, name: 'yen-yen', can_manage: false, organization_role: 'member' },
  { id: P3, name: 'tsumagoi', can_manage: true, organization_role: 'admin' },
]
/** The app open in the console (header switcher), or none. */
function setCurrentApp(id: string | null) {
  if (id) window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, id)
  else window.localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY)
}

let root: Root
let host: HTMLDivElement
const assign = vi.fn()

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  apiFetch.mockReset()
  assign.mockReset()
  setCurrentApp(P3)
  Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true })
  apiFetch.mockImplementation(async (path: string, init?: { body?: string }) => {
    if (path.startsWith('/v1/mcp-oauth/request')) {
      return { ok: true, data: { status: 'pending', client_name: 'Claude Code', granted_key_scopes: ['report:write', 'mcp:read', 'mcp:write'], redirect_host: 'localhost:4567' } }
    }
    if (path === '/v1/admin/projects') return { ok: true, data: { projects: PROJECTS } }
    if (path === '/v1/mcp-oauth/approve') return { ok: true, data: { redirect_to: `http://localhost:4567/callback?code=x&body=${encodeURIComponent(init?.body ?? '')}` } }
    return { ok: false }
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setCurrentApp(null)
})

async function render() {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [`/mcp-auth?txn=${TXN}`] }, createElement(McpAuthPage)))
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

const approveBody = () => JSON.parse(apiFetch.mock.calls.find(([p]) => p === '/v1/mcp-oauth/approve')![1].body as string)
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!
const radio = (value: string) => host.querySelector<HTMLInputElement>(`input[type=radio][value="${value}"]`)!
const statusText = () => host.querySelector('[data-testid="mcp-auth-status"]')?.textContent ?? ''

async function renderAt(entry: string) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [entry] }, createElement(McpAuthPage)))
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

describe('McpAuthPage — opened without a request', () => {
  // Screens check r8 (run b8b5a817, /mcp-auth): "Missing transaction id" named an internal id.
  it('says in plain words that the link has no request, and how to start again from any editor', async () => {
    await renderAt('/mcp-auth')
    const text = host.textContent ?? ''
    expect(text).toContain(MCP_AUTH_NO_REQUEST)
    expect(text.toLowerCase()).not.toContain('transaction')
    expect(MCP_AUTH_NO_REQUEST).toContain('MCP settings')
  })
})

describe('McpAuthPage — a request that is no longer pending', () => {
  async function renderWith(txn: Record<string, unknown>) {
    apiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/v1/mcp-oauth/request')) return { ok: true, data: { client_name: 'Claude Code', granted_key_scopes: ['mcp:read'], redirect_host: 'localhost:4567', ...txn } }
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: PROJECTS } }
      return { ok: false }
    })
    await render()
  }

  it('approved but never collected: explains the localhost hand-back instead of "already handled"', async () => {
    await renderWith({ status: 'approved', token_delivered: false })
    expect(host.textContent).toContain('has not picked it up')
    expect(host.textContent).not.toContain('already handled')
  })

  it('approved and collected: says the connection is complete', async () => {
    await renderWith({ status: 'approved', token_delivered: true })
    expect(host.textContent).toContain('Connection complete')
  })

  it('a client with a metadata document shows the host it came from next to its name (ADR 0097)', async () => {
    await renderWith({ status: 'pending', client_name: 'Claude', client_id_host: 'claude.ai' })
    expect(host.querySelector('[data-testid="mcp-auth-client-host"]')?.textContent).toBe('claude.ai')
  })

  it('says the name is the app\'s own, with the address it returns to', async () => {
    await renderWith({ status: 'pending', client_name: 'Claude\u202e Code' })
    expect(host.textContent).toContain('This app calls itself Claude Code')
    expect(host.querySelector('[data-testid="mcp-auth-return-host"]')?.textContent).toBe('localhost:4567')
    expect(host.querySelector('[data-testid="mcp-auth-unknown-return"]')).toBeNull()
  })

  it('warns when the return address is not this computer and not a known app, whatever the name says', async () => {
    await renderWith({ status: 'pending', client_name: 'Claude', redirect_host: 'app.example.com' })
    expect(host.querySelector('[data-testid="mcp-auth-unknown-return"]')?.textContent).toContain('app.example.com')
  })

  it('a known return address has no warning', async () => {
    await renderWith({ status: 'pending', client_name: 'My tool', redirect_host: 'claude.ai' })
    expect(host.querySelector('[data-testid="mcp-auth-unknown-return"]')).toBeNull()
  })

  it('a dynamically registered client shows no host', async () => {
    await renderWith({ status: 'pending' })
    expect(host.querySelector('[data-testid="mcp-auth-client-host"]')).toBeNull()
  })
})

const select = () => host.querySelector<HTMLSelectElement>('#mcp-auth-project')

describe('McpAuthPage', () => {
  it('offers one project, picked and all, starting on the app open in the console', async () => {
    await render()
    expect(host.textContent).toContain('All my apps')
    expect(host.textContent).toContain('Only the apps I pick')
    expect(host.textContent).toContain('One app')
    // One word for one thing, and the account that approves (2026-12-24).
    expect(host.textContent).not.toMatch(/project/i)
    expect(host.textContent).toContain('Signed in as sam@acme.example')
    expect(radio('project').checked).toBe(true)
    expect(radio('account').checked).toBe(false)
    // tsumagoi is open in the console; glot.it is first in the list.
    expect(select()!.value).toBe(P3)
  })

  it('loads projects from every team, not just the active one: an account key reaches them all', async () => {
    await render()
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/projects', { scope: 'none' })
  })

  it('approving as it opens posts a one-project grant for the current app, read only', async () => {
    await render()
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'project', project_id: P3, allow_write: false })
    expect(assign).toHaveBeenCalled()
  })

  it('all projects is a deliberate click, and an account key never ingests reports', async () => {
    await render()
    act(() => radio('account').click())
    expect(host.textContent).not.toContain('report:write')
    expect(host.textContent).toContain('mcp-oauth-account')
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'account', allow_write: false })
  })

  it('picked projects need at least one tick and post their ids', async () => {
    await render()
    act(() => radio('selected').click())
    expect(button('Approve connection').disabled).toBe(true)
    const yenYen = [...host.querySelectorAll('label')].find((l) => l.textContent?.includes('yen-yen') && l.querySelector('input[type=checkbox]'))!
    act(() => yenYen.querySelector('input')!.click())
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'selected', project_ids: [P2], allow_write: false })
  })

  it('one project offers only projects the user manages', async () => {
    await render()
    const options = [...host.querySelectorAll('select option')].map((o) => o.textContent)
    expect(options).toContain('glot.it')
    expect(options).not.toContain('yen-yen')
  })

  it('a current app the user cannot manage starts on picked projects with only it ticked', async () => {
    setCurrentApp(P2)
    await render()
    expect(radio('selected').checked).toBe(true)
    const ticked = [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter((b) => b.checked && b.dataset.testid !== 'mcp-auth-allow-write')
    expect(ticked).toHaveLength(1)
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'selected', project_ids: [P2], allow_write: false })
  })
})

describe('McpAuthPage with no current app', () => {
  it('picks nothing, not the first project: Approve waits until the person chooses', async () => {
    setCurrentApp(null)
    await render()
    expect(radio('project').checked).toBe(true)
    expect(select()!.value).toBe('')
    expect(button('Approve connection').disabled).toBe(true)
    expect(statusText()).toContain('pick an app')
    act(() => {
      select()!.value = P1
      select()!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(button('Approve connection').disabled).toBe(false)
    expect(statusText()).toContain('Next: Approve connection')
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'project', project_id: P1, allow_write: false })
  })

  it('an app id this account cannot see is ignored the same way', async () => {
    setCurrentApp('1000000a-0000-4000-8000-0000000000ff')
    await render()
    expect(select()!.value).toBe('')
    expect(button('Approve connection').disabled).toBe(true)
  })
})

describe('McpAuthPage status line', () => {
  it('asks to approve access while the request is waiting', async () => {
    await render()
    expect(statusText()).toContain('Next: Approve connection')
    expect(host.querySelector('h1')?.textContent).toContain('Connect an MCP client')
  })

  it('says to return to the MCP client after a safe approval', async () => {
    await render()
    await act(async () => { button('Approve connection').click() })
    expect(statusText()).toContain('Return to your MCP client')
    expect(host.querySelector('h1')?.textContent).toContain('Approved. Returning to your MCP client')
  })

  it('keeps the consent form and shows retry guidance when the redirect is refused', async () => {
    apiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/v1/mcp-oauth/request')) {
        return { ok: true, data: { status: 'pending', client_name: 'Claude Code', granted_key_scopes: ['mcp:read'], redirect_host: 'localhost:4567' } }
      }
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: PROJECTS } }
      if (path === '/v1/mcp-oauth/approve') return { ok: true, data: { redirect_to: 'javascript:alert(1)' } }
      return { ok: false }
    })
    await render()
    await act(async () => { button('Approve connection').click() })
    expect(assign).not.toHaveBeenCalled()
    expect(button('Approve connection').textContent).toContain('Approve connection')
    expect(host.textContent).toContain("Couldn't approve connection")
    expect(statusText()).toContain('try again')
  })

  it('keeps the denied heading and points at a retry from the client', async () => {
    await render()
    await act(async () => { button('Deny').click() })
    expect(host.querySelector('h1')?.textContent).toContain('Access denied')
    expect(statusText()).toContain('retry')
    // Consistency pass 2026-12-06: the paragraph repeated the status line word for word.
    expect(comprehensionProblems(host)).toEqual([])
    expect(host.textContent).toContain('You can close this tab.')
  })

  it('keeps the failure heading and points at a restart when the request cannot load', async () => {
    await renderAt('/mcp-auth')
    expect(host.querySelector('h1')?.textContent).toContain("Can't complete this connection")
    expect(statusText()).toBe(MCP_AUTH_NO_REQUEST)
    expect(statusText()).toContain('Start the connection again')
  })

  it('keeps the complete heading and says to return to the client', async () => {
    apiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/v1/mcp-oauth/request')) {
        return { ok: true, data: { status: 'approved', token_delivered: true, client_name: 'Claude Code', granted_key_scopes: ['mcp:read'], redirect_host: 'localhost:4567' } }
      }
      if (path === '/v1/admin/projects') return { ok: true, data: { projects: PROJECTS } }
      return { ok: false }
    })
    await render()
    expect(host.querySelector('h1')?.textContent).toContain('Connection complete')
    expect(statusText()).toContain('Return to your MCP client')
  })
})

describe('McpAuthPage read-only sign-ins (ADR 0097)', () => {
  function mockRequest(extra: Record<string, unknown>) {
    const base = apiFetch.getMockImplementation()!
    apiFetch.mockImplementation(async (path: string, init?: { body?: string }) => {
      if (path.startsWith('/v1/mcp-oauth/request')) {
        return {
          ok: true,
          data: { status: 'pending', client_name: 'Claude', granted_key_scopes: ['report:write', 'mcp:read', 'mcp:write'], redirect_host: 'claude.ai', ...extra },
        }
      }
      return base(path, init)
    })
  }
  const writeBox = () => host.querySelector<HTMLInputElement>('[data-testid="mcp-auth-allow-write"]')

  it('a ?features=chat sign-in starts on one project, read only, and approves nothing until clicked', async () => {
    mockRequest({ write_requested: true, read_only_url: true })
    await render()
    expect(radio('project').checked).toBe(true)
    expect(writeBox()?.checked).toBe(false)
    expect(host.textContent).not.toContain('mcp:write')
    // A new client is never approved by loading the page.
    expect(apiFetch.mock.calls.some(([p]) => p === '/v1/mcp-oauth/approve')).toBe(false)
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'project', project_id: P3, allow_write: false })
  })

  it('write on a chat sign-in is an explicit opt-in', async () => {
    mockRequest({ write_requested: true, read_only_url: true })
    await render()
    act(() => writeBox()!.click())
    expect(host.textContent).toContain('mcp:write')
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toMatchObject({ allow_write: true })
  })

  it('a client that asked only to read gets no write box', async () => {
    mockRequest({ write_requested: false, read_only_url: false, granted_key_scopes: ['mcp:read'] })
    await render()
    expect(writeBox()).toBeNull()
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'project', project_id: P3, allow_write: false })
  })

  // G18 (2026-12-04): this used to start on all projects with write ticked.
  // Now an editor sign-in that asks for write starts like any other: one
  // project, the current app, write unticked until the person ticks it.
  it('an editor sign-in that asked for write starts on one project with write unticked', async () => {
    mockRequest({ write_requested: true, read_only_url: false })
    await render()
    expect(radio('project').checked).toBe(true)
    expect(writeBox()?.checked).toBe(false)
    expect(host.textContent).not.toContain('mcp:write')
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'project', project_id: P3, allow_write: false })
  })

  it('ticking write on an editor sign-in sends it', async () => {
    mockRequest({ write_requested: true, read_only_url: false })
    await render()
    act(() => writeBox()!.click())
    expect(host.textContent).toContain('mcp:write')
    await act(async () => { button('Approve connection').click() })
    expect(approveBody()).toEqual({ txn: TXN, access: 'project', project_id: P3, allow_write: true })
  })
})
