/**
 * The page that approves a terminal says what the terminal gets. That list is the set of routes
 * that accept the terminal's sign-in, so a route added or removed there has to change the text.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('../lib/supabase', () => ({ apiFetch }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: { user: { email: 'sam@acme.example' } }, signInWithGoogle: signIn }) }))
const signIn = vi.hoisted(() => vi.fn(async (_meta: unknown, _opts: { next: string }): Promise<{ error?: string }> => ({})))
const addAccount = vi.hoisted(() => vi.fn((start: () => Promise<{ error?: string }>) => start()))
vi.mock('../lib/accountSessions', () => ({ addAccount }))
vi.mock('../lib/authProviders', () => ({ useEnabledAuthProviders: () => ({ providers: { google: true, github: false }, loading: false, known: true }) }))
vi.mock('../components/cli-auth/CliAuthReadout', () => ({ CliAuthReadout: () => null }))
import { CliAuthPage } from './CliAuthPage'

const FUNCTIONS = resolve(__dirname, '../../../../packages/server/supabase/functions')

/** Each route that accepts the terminal's sign-in, and the words on the page that say so. */
const ROUTES: Record<string, string> = {
  'GET /v1/cli/projects': 'see the apps in teams where you are owner or admin',
  'POST /v1/cli/projects': 'add an app',
  'POST /v1/cli/projects/:id/keys': 'create and remove keys for those apps',
  'DELETE /v1/cli/projects/:id/keys/:keyPrefix/revoke': 'create and remove keys for those apps',
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory() ? (f.name === 'node_modules' ? [] : sources(join(dir, f.name))) : /(?<!\.test)\.ts$/.test(f.name) ? [readFileSync(join(dir, f.name), 'utf8')] : [])
}
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const GUARD = /\b(?:cliTokenAuth|cliOrLazycowAuth|deviceTokenAuth)\b/g

describe('what an approved terminal gets', () => {
  it('names every route that accepts its sign-in', () => {
    const guarded = sources(FUNCTIONS).map(code).filter((text) => text.match(GUARD))
    const found = guarded.flatMap((text) =>
      [...text.matchAll(/\.(get|post|put|patch|delete)\(\s*'([^']+)',\s*(?:cliTokenAuth|cliOrLazycowAuth)\b/g)].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`))
    expect(found.sort(), 'Another set of routes accepts the terminal sign-in now. Update the list in TerminalGets (pages/CliAuthPage.tsx) so the page says it, then ROUTES here.')
      .toEqual(Object.keys(ROUTES).sort())
    // Two definitions, their two calls, the function itself, and one use per route: a guard put on in
    // another way (app.use, a wrapper) would not match the pattern above.
    expect(guarded.flatMap((text) => text.match(GUARD)!), 'The terminal sign-in is used in a way this test does not read. Check the list in TerminalGets (pages/CliAuthPage.tsx).')
      .toHaveLength(5 + found.length)
  })

  describe('on the page', () => {
    let host: HTMLDivElement
    let root: Root
    beforeEach(() => {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    })
    afterEach(async () => {
      await act(async () => root.unmount())
      host.remove()
    })
    const open = async (path: string) => {
      apiFetch.mockResolvedValue({ ok: true, data: { status: 'pending', claimed: false, client: 'cli', startedAt: null, from: null } })
      await act(async () => root.render(<MemoryRouter initialEntries={[path]}><CliAuthPage /></MemoryRouter>))
    }

    it.each(['/cli-auth?code=BCDF-GHJK', '/cli-auth'])('is there before anyone presses Approve: %s', async (path) => {
      await open(path)
      const text = host.querySelector('[data-testid="cli-gets"]')?.textContent ?? ''
      expect(text).toContain('Signed in as sam@acme.example')
      expect(text).toContain('For 10 minutes from the start of this request, this terminal can:')
      for (const words of Object.values(ROUTES)) expect(text).toContain(words)
      expect(text).toContain('A key can send and read reports, make changes and start fixes, as far as the terminal asks for it.')
      expect(text).toContain('It works until you remove it under Manage apps.')
    })

    describe('when the terminal asked for one app', () => {
      const APP = '11111111-2222-4333-8444-555555555555'
      const openFor = async (projects: unknown) => {
        apiFetch.mockImplementation(async (path: string) =>
          path === '/v1/admin/projects'
            ? projects
            : { ok: true, data: { status: 'pending', claimed: false, client: 'cli', startedAt: null, from: null } })
        await act(async () => root.render(<MemoryRouter initialEntries={[`/cli-auth?code=BCDF-GHJK&app=${APP}`]}><CliAuthPage /></MemoryRouter>))
        return host.textContent ?? ''
      }
      afterEach(() => vi.clearAllMocks())
      const list = (over: object[]) => ({ ok: true, data: { projects: over } })
      const approve = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Approve CLI connection'))!

      it('says before Approve that this account does not have it, and still lets the person decide', async () => {
        expect(await openFor(list([{ id: 'other', name: 'Blog', can_manage: true }]))).toContain('This account does not have the app your terminal asked for')
        expect(approve().disabled).toBe(false)
      })
      it('says that a member gets no key for it', async () => {
        expect(await openFor(list([{ id: APP, name: 'Shop', can_manage: false }]))).toContain('This account is not an owner or admin of Shop')
      })
      it.each([['it may use it', list([{ id: APP, name: 'Shop', can_manage: true }])], ['the list did not load', { ok: false }]])('says nothing when %s', async (_when, answer) => {
        expect(await openFor(answer)).not.toContain('This account')
      })
      it('comes back to the same app after signing in with another account', async () => {
        await openFor(list([]))
        await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Use another account')!.click())
        await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Another Google account')!.click())
        expect(signIn).toHaveBeenLastCalledWith(undefined, { next: `/cli-auth?code=BCDF-GHJK&app=${APP}` })
      })
    })

    const press = (words: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(words))!.click())

    it('changes to another account before anyone presses Approve, and comes back with the code of the link', async () => {
      signIn.mockClear()
      apiFetch.mockClear()
      await open('/cli-auth?code=BCDF-GHJK')
      expect(host.textContent).not.toContain('Another Google account')
      await press('Use another account')
      expect(host.textContent).not.toContain('Another GitHub account')
      await press('Another Google account')
      expect(addAccount).toHaveBeenCalledTimes(1)
      expect(signIn).toHaveBeenCalledWith(undefined, { next: '/cli-auth?code=BCDF-GHJK' })
      expect(apiFetch).not.toHaveBeenCalledWith('/v1/cli/auth/device/approve', expect.anything())
    })

    it('comes back with a code that was typed, and says when the sign-in did not start', async () => {
      signIn.mockClear()
      signIn.mockResolvedValueOnce({ error: 'Google did not answer' })
      await open('/cli-auth')
      const input = host.querySelector('input')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'BCDF-GHJK')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await press('Use another account')
      await press('Another Google account')
      expect(signIn).toHaveBeenCalledWith(undefined, { next: '/cli-auth?code=BCDF-GHJK' })
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Google did not answer')
    })

    it('names the account once the terminal has its sign-in, and promises nothing about the setup', async () => {
      await open('/cli-auth?code=BCDF-GHJK')
      expect(host.textContent).not.toMatch(/continues automatically/)
      apiFetch.mockResolvedValue({ ok: true, data: { status: 'approved', claimed: true, message: '' } })
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Approve CLI connection'))!.click())
      expect(host.querySelector('h1')?.textContent).toBe('Approved as sam@acme.example. Go back to your terminal')
      expect(host.textContent).not.toMatch(/wizard|install|continu|\.env/i)
    })
  })
})
