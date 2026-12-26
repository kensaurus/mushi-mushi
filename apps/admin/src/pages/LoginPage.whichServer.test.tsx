/**
 * @vitest-environment jsdom
 *
 * The first screen of the hosted app on a home screen (2026-12-25): our server or your own. Your own opens at
 * its own address, and the address is all that stays on the phone.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ cloud: true, installed: true, linkProblem: null as string | null, sent: vi.fn() }))
vi.mock('../lib/env', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), isCloudMode: () => m.cloud }))
vi.mock('../lib/standalone', () => ({ isStandalone: () => m.installed }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: null, user: null, loading: false, linkProblem: m.linkProblem }) }))
vi.mock('../lib/authProviders', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useEnabledAuthProviders: () => ({ providers: { google: true, github: true, passkeys: false }, loading: false }),
}))
vi.mock('../lib/supabase', () => ({ apiFetch: m.sent, supabase: { auth: {} } }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn(), warn: vi.fn() }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { LoginPage } from './LoginPage'
import { rememberLoginEmail } from '../lib/rememberedLogin'

let host: HTMLDivElement
let root: Root
const opened: string[] = []
const start = async (at: string | { pathname: string; state: unknown } = { pathname: '/login', state: { from: { pathname: '/', search: '?source=pwa' } } }) => {
  act(() => root?.unmount())
  root = createRoot(host)
  await act(async () => root.render(<MemoryRouter initialEntries={[at]}><LoginPage /></MemoryRouter>))
}
const q = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`)
const asked = () => q('which-server') !== null
const pick = (words: string) => act(() => { [...host.querySelectorAll('label')].find((l) => l.textContent!.includes(words))!.querySelector('input')!.click() })
const type = (value: string) => act(() => {
  const input = host.querySelector<HTMLInputElement>('input[type="url"]')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const enter = () => act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })

beforeEach(() => {
  localStorage.clear()
  Object.assign(m, { cloud: true, installed: true, linkProblem: null })
  m.sent.mockClear()
  opened.length = 0
  window.matchMedia = ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never
  host = document.body.appendChild(document.createElement('div'))
  host.addEventListener('click', (e) => {
    const a = (e.target as Element).closest('a')
    if (a) { opened.push(a.href); e.preventDefault() }
  })
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it('ours is chosen first: one tap to sign in, and it does not ask again', async () => {
  await start()
  expect(asked()).toBe(true)
  await act(async () => q('which-server-ours')!.click())
  expect(asked()).toBe(false)
  expect(host.querySelector('#email')).not.toBeNull()
  await start()
  expect(asked()).toBe(false)
  // The way back.
  await act(async () => q('login-own-server')!.click())
  expect(asked()).toBe(true)
})

it('your own: shows the full address before it opens, opens that address in its own page, and asks nobody else', async () => {
  await start()
  pick('My own server')
  type('bugs.acme.example')
  expect(q('which-server-address')!.textContent).toBe('https://bugs.acme.example')
  const link = q<HTMLAnchorElement>('which-server-open')!
  expect([link.getAttribute('href'), link.target, link.rel]).toEqual(['https://bugs.acme.example', '_blank', 'noopener noreferrer'])
  expect(localStorage).toHaveLength(0)
  enter()
  expect(opened).toEqual(['https://bugs.acme.example/'])
  expect({ ...localStorage }).toEqual({ 'mushi:server': 'https://bugs.acme.example' })
  expect(m.sent).not.toHaveBeenCalled()
  // Next time the address stands there, one tap away, also for somebody who once signed in here.
  rememberLoginEmail('someone@example.com')
  await start()
  expect(q('which-server-open')!.getAttribute('href')).toBe('https://bugs.acme.example')
})

it('an address that does not open says why when it is pressed, and nothing is kept', async () => {
  await start()
  pick('My own server')
  type('http://bugs.acme.example')
  expect(host.textContent).not.toContain('Use https')
  enter()
  expect(host.textContent).toContain('Use https://')
  expect(q('which-server-open')).toBeNull()
  expect(localStorage).toHaveLength(0)
})

it('our own address typed as "my own" just goes to sign in', async () => {
  await start()
  pick('My own server')
  type(window.location.origin)
  expect(q('which-server-open')).toBeNull()
  await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Go to sign in')!.click() })
  expect(asked()).toBe(false)
})

it('a changed value in storage never becomes a link', async () => {
  localStorage.setItem('mushi:server', 'javascript:alert(1)')
  await start()
  expect(asked()).toBe(true)
  expect(host.querySelector('a[href^="javascript"]')).toBeNull()
})

it.each<[string, () => void, Parameters<typeof start>[0]]>([
  ['in a browser tab', () => { m.installed = false }, undefined],
  ['on a self-hosted console', () => { m.cloud = false }, undefined],
  ['to somebody who signed in here before', () => { rememberLoginEmail('someone@example.com') }, undefined],
  ['after a mail link that failed', () => { m.linkProblem = 'expired' }, undefined],
  ['from a notice about a bug', () => {}, '/login?next=%2Freports%2Fa1'],
  ['on the way to sign up', () => {}, '/signup'],
  ['to a tester', () => {}, '/login?as=tester'],
])('is not asked %s', async (_when, set, at) => {
  set()
  await start(at)
  expect(asked()).toBe(false)
})
