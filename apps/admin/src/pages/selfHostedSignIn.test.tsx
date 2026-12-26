/**
 * @vitest-environment jsdom
 *
 * A console someone runs themselves may have no Google or GitHub sign-in, take no new accounts and
 * have no mail server. The sign-in server reports a mail it never sent as sent, so the page says who
 * to ask, in the same words for every address.
 */
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({ cloud: false, known: true, google: false, signupClosed: true, sso: false }))
vi.mock('../lib/env', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), isCloudMode: () => server.cloud }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: null, user: null, loading: false }) }))
vi.mock('../lib/authProviders', () => ({
  useEnabledAuthProviders: () => ({
    providers: { google: server.google, github: false, passkeys: false, signupClosed: server.signupClosed, sso: server.sso },
    loading: false,
    known: server.known,
  }),
}))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })), supabase: { auth: {} } }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn(), warn: vi.fn() }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
async function draw(node: ReactElement, path = '/'): Promise<string> {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  roots.push(root)
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [path] }, node)))
  return host.textContent ?? ''
}
async function login(path: string): Promise<string> {
  vi.resetModules()
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  const { LoginPage } = await import('./LoginPage')
  return draw(createElement(LoginPage), path)
}
beforeEach(() => {
  Object.assign(server, { cloud: false, known: true, google: false, signupClosed: true, sso: false })
  // The page asks the sign-in server how it is: no answer here, and none after the test is over.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('says which way of signing in there is', async () => {
  expect(await login('/login')).toContain('Google and GitHub sign-in are not set up on this server. Use your email and password.')
})

it('claims nothing about Google and GitHub while the server has not answered', async () => {
  server.known = false
  const text = await login('/login')
  expect(text).not.toContain('not set up')
  expect(text).toContain('Use your account on this server.')
})

it('offers no sign-up on a server that takes none', async () => {
  const text = await login('/login')
  expect(text).toContain('No account? Ask the person who runs this server.')
  expect(text).not.toContain('Sign up')
  const closed = await login('/signup')
  expect(closed).toContain('This server takes no new sign-ups')
  expect(closed).toContain('Ask the person who runs it for an account.')
  expect(document.querySelector('[data-testid="signup-closed"] form')).toBeNull()
})

it('offers single sign-on only where the server has it', async () => {
  expect(await login('/login')).not.toContain('Sign in with SSO')
  server.sso = true
  expect(await login('/login')).toContain('Sign in with SSO')
})

it('offers it on a self-hosted server that does', async () => {
  server.signupClosed = false
  expect(await login('/login')).toContain("Don't have an account?")
  expect(await login('/signup')).toContain('This creates an account on this server only.')
})

it('says who to ask when no mail comes, and only on a self-hosted console', async () => {
  const { MailOnItsWay } = await import('../components/MailOnItsWay')
  const answer = () => draw(createElement(MailOnItsWay, { email: 'sam@acme.example', link: 'a reset link' }))
  expect(await answer()).toContain('If an account uses sam@acme.example, a reset link is on its way.')
  expect(await answer()).toContain('This server may not send mail: ask the person who runs it.')
  server.cloud = true
  expect(await answer()).not.toContain('the person who runs it')
})
