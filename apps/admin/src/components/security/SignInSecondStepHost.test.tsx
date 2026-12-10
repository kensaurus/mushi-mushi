/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/security/SignInSecondStepHost.test.tsx
 * PURPOSE: The second step right after sign-in is the behaviour, not a setting (R4-2; the owner's
 *          decision, 2026-12-10): the console asks whenever the session is aal1 and Supabase says
 *          aal2 is possible; never without a factor or when the session is aal2 already; the
 *          6-digit code for an authenticator app (even when the person-proof status cannot be
 *          read); a passkey only where the server offers passkeys; never during password recovery,
 *          on an email-link page, or before sign-in.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  aal: { currentLevel: 'aal1', nextLevel: 'aal2' } as { currentLevel: string; nextLevel: string },
  totp: [] as Array<{ id: string }>,
  webauthn: [] as Array<{ id: string }>,
  status: { ok: true, status: { passkeys: false } } as { ok: boolean; status?: { passkeys: boolean }; error?: string },
  readStatus: vi.fn(),
  verify: vi.fn(),
  signOut: vi.fn(),
  user: { id: 'u1' } as { id: string } | null,
  recovery: false,
}))
vi.mock('../../lib/supabase', () => ({
  apiFetch: vi.fn(),
  syncAccessToken: vi.fn(async () => {}),
  supabase: {
    auth: {
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: mocks.aal, error: null }),
        listFactors: async () => ({ data: { totp: mocks.totp, webauthn: mocks.webauthn }, error: null }),
      },
    },
  },
}))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: mocks.user, signOut: mocks.signOut, isPasswordRecovery: mocks.recovery }) }))
vi.mock('../../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: mocks.readStatus,
  verifyItsYou: mocks.verify,
}))

import { SignInSecondStepHost } from './SignInSecondStepHost'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const reload = vi.fn()

beforeEach(() => {
  mocks.aal = { currentLevel: 'aal1', nextLevel: 'aal2' }
  mocks.totp = [{ id: 't1' }]
  mocks.webauthn = []
  mocks.status = { ok: true, status: { passkeys: false } }
  mocks.readStatus.mockReset().mockImplementation(async () => mocks.status)
  mocks.verify.mockReset().mockResolvedValue({ ok: true })
  mocks.user = { id: 'u1' }
  mocks.recovery = false
  reload.mockReset()
  vi.stubGlobal('location', { ...window.location, reload })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function render(path = '/reports') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(SignInSecondStepHost)))
  })
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}
async function renderAgain(path?: string) {
  act(() => root.unmount())
  root = createRoot(host)
  await render(path)
}
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

describe('SignInSecondStepHost', () => {
  it('asks for the 6-digit code right after sign-in when the account has an authenticator app', async () => {
    await render()
    expect(q('sign-in-second-step')).not.toBeNull()
    expect(q('two-step-code')).not.toBeNull()
    expect(q('sign-in-second-step-passkey')).toBeNull()
    expect(q('sign-in-second-step')!.textContent).not.toMatch(/passkey/i)
    // The common case makes no API call (and so sends no new-factor email).
    expect(mocks.readStatus).not.toHaveBeenCalled()
  })

  it('never asks a session that is two-step already, or an account with no factor', async () => {
    mocks.aal = { currentLevel: 'aal2', nextLevel: 'aal2' }
    await render()
    expect(q('sign-in-second-step')).toBeNull()
    mocks.aal = { currentLevel: 'aal1', nextLevel: 'aal1' }
    mocks.totp = []
    await renderAgain()
    expect(q('sign-in-second-step')).toBeNull()
  })

  it('still asks for the code when the status cannot be read', async () => {
    mocks.webauthn = [{ id: 'k1' }]
    mocks.status = { ok: false, error: 'Mushi Mushi could not check your account. Try again.' }
    await render()
    expect(q('two-step-code')).not.toBeNull()
    expect(q('sign-in-second-step-passkey')).toBeNull()
  })

  it('asks for a passkey only where the server offers passkeys, and reloads two-step', async () => {
    mocks.totp = []
    mocks.webauthn = [{ id: 'k1' }]
    // Not offered: nothing to ask with.
    await render()
    expect(q('sign-in-second-step')).toBeNull()
    mocks.status = { ok: true, status: { passkeys: true } }
    await renderAgain()
    expect(q('sign-in-second-step')).not.toBeNull()
    await act(async () => q('sign-in-second-step-passkey')!.click())
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(mocks.verify).toHaveBeenCalledWith({ id: 'k1', type: 'webauthn' })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('skips during password recovery and on the email-link pages, and before sign-in', async () => {
    mocks.recovery = true
    await render()
    expect(q('sign-in-second-step')).toBeNull()
    mocks.recovery = false
    await renderAgain('/reset-password')
    expect(q('sign-in-second-step')).toBeNull()
    await renderAgain('/auth/confirm')
    expect(q('sign-in-second-step')).toBeNull()
    mocks.user = null
    await renderAgain()
    expect(q('sign-in-second-step')).toBeNull()
  })
})
