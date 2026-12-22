/**
 * @vitest-environment jsdom
 *
 * mushi-report e07ea982: a confirmation link that failed lost where the sign-up was headed (a team
 * invite, a deep link). The new email and both ways to sign in must still lead there.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ verifyOtp: vi.fn(), getSession: vi.fn(), resend: vi.fn() }))
vi.mock('../lib/supabase', () => ({ supabase: { auth } }))

import { AuthConfirmPage } from './AuthConfirmPage'

const INVITE = '/invite/accept?token=abc'
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  auth.verifyOtp.mockResolvedValue({ error: { message: 'Token has expired or is invalid' } })
  auth.getSession.mockResolvedValue({ data: { session: null } })
  auth.resend.mockReset().mockResolvedValue({ error: null })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function open(redirectTo: string | null): Promise<void> {
  const search = `?token_hash=t&type=signup${redirectTo ? `&redirect_to=${encodeURIComponent(`${window.location.origin}${redirectTo}`)}` : ''}`
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [`/auth/confirm${search}`] }, createElement(AuthConfirmPage))))
}

async function resend(): Promise<string> {
  const input = host.querySelector<HTMLInputElement>('#resend-email')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'new@example.com')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  return (auth.resend.mock.calls[0]![0] as { options: { emailRedirectTo: string } }).options.emailRedirectTo
}

const signIn = () => host.querySelector('a')!.getAttribute('href')

it('an expired invite sign-up link keeps the invite, in the new email and in sign-in', async () => {
  await open(INVITE)
  expect(signIn()).toBe(`/login?next=${encodeURIComponent(INVITE)}`)
  expect(await resend()).toMatch(/\/invite\/accept\?token=abc$/)
  expect(signIn()).toBe(`/login?next=${encodeURIComponent(INVITE)}`)
})

it('a plain sign-up still leads to setup', async () => {
  await open(null)
  expect(signIn()).toBe('/login')
  expect(await resend()).toMatch(/\/onboarding$/)
})
