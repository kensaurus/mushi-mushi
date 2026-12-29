// @vitest-environment jsdom
/** The device sign-in's approval page names who asks: Lazycow Studio (ADR 0074, third note), or our own CLI. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('../lib/supabase', () => ({ apiFetch }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: { user: { email: 'sam@acme.example' } } }) }))
vi.mock('../lib/accountSessions', () => ({ addAccount: vi.fn() }))
vi.mock('../lib/authProviders', () => ({ useEnabledAuthProviders: () => ({ providers: {}, loading: false, known: true }) }))
vi.mock('../components/cli-auth/CliAuthReadout', () => ({ CliAuthReadout: () => <div data-testid="readout" /> }))
import { CliAuthPage } from './CliAuthPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let claimed = false
const show = async (client: string | undefined) => {
  apiFetch.mockImplementation(async (path: string) =>
    path.includes('/status') ? { ok: true, data: { status: 'pending', claimed, client, startedAt: null, from: null } } : { ok: true, data: { message: '' } })
  await act(async () => root.render(<MemoryRouter initialEntries={['/cli-auth?code=BCDF-GHJK']}><CliAuthPage /></MemoryRouter>))
}
const press = (text: string) => act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!.click() })

beforeEach(() => {
  claimed = false
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  apiFetch.mockReset()
})

describe('the approval page', () => {
  it('names Lazycow and what it gets, and never the terminal', async () => {
    await show('lazycow')
    expect(host.querySelector('h1')?.textContent).toBe('Connect Lazycow Studio')
    expect(host.querySelector('[data-testid="lazycow-gets"]')?.textContent).toContain('Cannot read reports')
    expect(host.textContent).toContain('BCDF-GHJK')
    expect(host.textContent).not.toMatch(/terminal|mushi login|CLI/)
    claimed = true
    await press('Approve Lazycow')
    expect(apiFetch).toHaveBeenCalledWith('/v1/cli/auth/device/approve', expect.objectContaining({ body: JSON.stringify({ user_code: 'BCDF-GHJK' }) }))
    await show('lazycow')
    expect(host.querySelector('h1')?.textContent).toMatch(/Lazycow/)
    expect(host.textContent).not.toMatch(/terminal|CLI/)
  })

  it('says so when Lazycow is denied', async () => {
    await show('lazycow')
    await press('Deny')
    expect(host.textContent).toContain('Lazycow got nothing')
  })

  it.each([['cli'], [undefined]])('stays the CLI page for %s', async (client) => {
    await show(client)
    expect(host.querySelector('h1')?.textContent).toBe('Connect your CLI')
    expect(host.textContent).toContain('Approve CLI connection')
    expect(host.querySelector('[data-testid="lazycow-gets"]')).toBeNull()
  })
})
