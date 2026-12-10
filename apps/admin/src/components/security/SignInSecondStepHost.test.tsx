/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/security/SignInSecondStepHost.test.tsx
 * PURPOSE: "Ask for my passkey right after I sign in" (R4-2, `require_mfa_at_sign_in`, default off):
 *          the console asks only when the setting is on and this session has not passed its second
 *          step; a passkey check reloads into a two-step session; off, it never asks.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonFactor } from '../../lib/personProof'

const mocks = vi.hoisted(() => ({
  setting: true,
  factors: [] as PersonFactor[],
  aal: { currentLevel: 'aal1', nextLevel: 'aal2' } as { currentLevel: string; nextLevel: string },
  verify: vi.fn(),
  signOut: vi.fn(),
}))
vi.mock('../../lib/supabase', () => ({
  apiFetch: vi.fn(),
  syncAccessToken: vi.fn(async () => {}),
  supabase: { auth: { mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: mocks.aal, error: null }) } } },
}))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' }, signOut: mocks.signOut }) }))
vi.mock('../../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: vi.fn(async () => ({
    ok: true,
    status: { factors: mocks.factors, hasFactor: mocks.factors.length > 0, canProve: true, pending: [], windowSeconds: 120, alertsSent: 0, requireMfaAtSignIn: mocks.setting },
  })),
  verifyItsYou: mocks.verify,
}))

import { SignInSecondStepHost } from './SignInSecondStepHost'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const key: PersonFactor = { id: 'f1', type: 'webauthn', name: 'Laptop', createdAt: '2026-12-01T00:00:00Z', alertedAt: '2026-12-01T00:00:00Z', confirmedAt: null, counts: true }
let host: HTMLDivElement
let root: Root
const reload = vi.fn()

beforeEach(() => {
  mocks.setting = true
  mocks.factors = [key]
  mocks.aal = { currentLevel: 'aal1', nextLevel: 'aal2' }
  mocks.verify.mockReset().mockResolvedValue({ ok: true })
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

async function render() {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(SignInSecondStepHost)))
  })
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

describe('SignInSecondStepHost', () => {
  it('asks for the passkey right after sign-in when the setting is on, and reloads two-step', async () => {
    await render()
    expect(q('sign-in-second-step')).not.toBeNull()
    await act(async () => q('sign-in-second-step-passkey')!.click())
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(mocks.verify).toHaveBeenCalledWith({ id: 'f1', type: 'webauthn' })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('never asks when the setting is off (the default)', async () => {
    mocks.setting = false
    await render()
    expect(q('sign-in-second-step')).toBeNull()
  })

  it('never asks a session that already passed its second step, or a person with no factor', async () => {
    mocks.aal = { currentLevel: 'aal2', nextLevel: 'aal2' }
    await render()
    expect(q('sign-in-second-step')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    mocks.aal = { currentLevel: 'aal1', nextLevel: 'aal2' }
    mocks.factors = []
    await render()
    expect(q('sign-in-second-step')).toBeNull()
  })

  it('asks for the code when the only factor is an authenticator app', async () => {
    mocks.factors = [{ ...key, id: 't1', type: 'totp' }]
    await render()
    expect(q('sign-in-second-step')).not.toBeNull()
    expect(q('sign-in-second-step-passkey')).toBeNull()
  })
})
