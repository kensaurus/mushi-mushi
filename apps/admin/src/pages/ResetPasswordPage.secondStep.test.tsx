/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ResetPasswordPage.secondStep.test.tsx
 * PURPOSE: A recovery link signs in one-step, and Supabase Auth refuses a new password from such a
 *          session when the account has an authenticator app ("AAL2 session is required to update
 *          email or password when MFA is enabled", seen on GoTrue 2.197, 2026-12-18). The page asks
 *          for the code first, from any of the person's apps, and the "verify it's you" dialog
 *          that follows an API refusal never covers it.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  level: 'aal1',
  totp: [] as Array<{ id: string }>,
  goodApp: 't1',
  passwordError: undefined as string | undefined,
  updatePassword: vi.fn(),
}))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(),
  supabase: {
    auth: {
      mfa: {
        listFactors: async () => ({ data: { totp: mocks.totp, webauthn: [], all: mocks.totp }, error: null }),
        getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: mocks.level, nextLevel: mocks.totp.length ? 'aal2' : 'aal1' }, error: null }),
        challengeAndVerify: async ({ factorId }: { factorId: string }) => {
          if (factorId !== mocks.goodApp) return { error: new Error('invalid') }
          mocks.level = 'aal2'
          return { error: null }
        },
      },
    },
  },
}))
vi.mock('../lib/auth', () => ({
  useAuth: () => ({ isPasswordRecovery: true, updatePassword: mocks.updatePassword, session: { user: { id: 'u1' } }, loading: false, signOut: vi.fn() }),
}))

import { ResetPasswordPage } from './ResetPasswordPage'
import { TwoStepRequiredHost } from '../components/security/TwoStepRequiredHost'
import { MFA_REQUIRED_EVENT } from '../lib/mfa'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.level = 'aal1'
  mocks.totp = [{ id: 't1' }, { id: 't2' }]
  mocks.goodApp = 't2'
  mocks.updatePassword.mockReset().mockImplementation(async () =>
    mocks.level === 'aal2' ? {} : { error: 'AAL2 session is required to update email or password when MFA is enabled.' },
  )
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const submitButton = () => [...document.querySelectorAll('button[type="submit"]')].find((b) => /password/i.test(b.textContent ?? '')) as HTMLButtonElement
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
async function show() {
  await act(async () =>
    root.render(createElement(MemoryRouter, { initialEntries: ['/reset-password'] }, createElement(ResetPasswordPage), createElement(TwoStepRequiredHost))),
  )
  await settle()
}
async function enterCode() {
  const code = document.querySelector('input[autocomplete="one-time-code"]') as HTMLInputElement
  act(() => type(code, '123456'))
  await act(async () => {
    code.form!.requestSubmit()
  })
  await settle()
}
async function setPassword() {
  act(() => {
    type(document.getElementById('new-password') as HTMLInputElement, 'a-new-password')
    type(document.getElementById('confirm-password') as HTMLInputElement, 'a-new-password')
  })
  await act(async () => {
    submitButton().form!.requestSubmit()
  })
  await settle()
}

describe('reset password with two-step sign-in', () => {
  it('asks for the code first, takes one from the second app, then sets the password', async () => {
    await show()
    expect(q('reset-second-step')).not.toBeNull()
    // A form of its own: inside the password form, sending the code also sent the empty password.
    expect(q('reset-second-step')!.closest('form')).toBeNull()
    expect(submitButton().disabled).toBe(true)
    await enterCode()
    expect(q('reset-second-step')).toBeNull()
    expect(submitButton().disabled).toBe(false)
    await setPassword()
    expect(mocks.updatePassword).toHaveBeenCalledWith('a-new-password')
    expect(document.body.textContent).toMatch(/Password updated/)
  })

  it('no authenticator app: no code, the form works as before', async () => {
    mocks.totp = []
    mocks.updatePassword.mockImplementation(async () => ({}))
    await show()
    expect(q('reset-second-step')).toBeNull()
    expect(submitButton().disabled).toBe(false)
    await setPassword()
    expect(document.body.textContent).toMatch(/Password updated/)
  })

  it('if Supabase Auth still refuses for want of the step, the page says so and asks for the code', async () => {
    mocks.totp = []
    mocks.updatePassword.mockImplementation(async () => ({ error: 'AAL2 session is required to update email or password when MFA is enabled.' }))
    await show()
    await setPassword()
    expect(document.body.textContent).toMatch(/Enter the code from your authenticator app first/)
    expect(document.body.textContent).not.toMatch(/Password updated/)
  })

  it('the "verify it\'s you" dialog never covers the reset page', async () => {
    await show()
    act(() => void window.dispatchEvent(new Event(MFA_REQUIRED_EVENT)))
    await settle()
    expect(q('two-step-required')).toBeNull()
    expect(q('reset-second-step')).not.toBeNull()
  })
})
