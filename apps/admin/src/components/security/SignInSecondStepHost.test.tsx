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
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  aal: { currentLevel: 'aal1', nextLevel: 'aal2' } as { currentLevel: string; nextLevel: string },
  aalError: null as Error | null,
  aalNever: false,
  goodApp: 't1',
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
        getAuthenticatorAssuranceLevel: () =>
          mocks.aalNever ? new Promise(() => {}) : Promise.resolve(mocks.aalError ? { data: null, error: mocks.aalError } : { data: mocks.aal, error: null }),
        listFactors: async () => ({ data: { totp: mocks.totp, webauthn: mocks.webauthn }, error: null }),
        challengeAndVerify: async ({ factorId }: { factorId: string }) => ({ error: factorId === mocks.goodApp ? null : new Error('invalid code') }),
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

import { setOnline } from '../../lib/__fixtures__/fakeCaches'
import { SecondStepGate, SignInSecondStepHost } from './SignInSecondStepHost'

/** SignInSecondStepHost's own limits: the plain line after a second, the page after five. */
const SLOW_AFTER_MS = 1_000
const CHECK_LIMIT_MS = 5_000

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const reload = vi.fn()

beforeEach(() => {
  setOnline(true)
  mocks.aal = { currentLevel: 'aal1', nextLevel: 'aal2' }
  mocks.aalError = null
  mocks.aalNever = false
  mocks.goodApp = 't1'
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
  vi.useRealTimers()
})

/** Type into a React-controlled input. */
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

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

  it('without a network it opens at once and asks nothing; with one again it does ask', async () => {
    setOnline(false)
    mocks.aalNever = true
    await render()
    expect(q('sign-in-second-step')).toBeNull()
    mocks.aalNever = false
    await act(async () => {
      setOnline(true)
      window.dispatchEvent(new Event('online'))
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(q('sign-in-second-step')).not.toBeNull()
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

  it('takes a code from any of the person\'s authenticator apps, not only the first', async () => {
    mocks.totp = [{ id: 't1' }, { id: 't2' }]
    mocks.goodApp = 't2'
    await render()
    const input = document.querySelector('input[autocomplete="one-time-code"]') as HTMLInputElement
    act(() => type(input, '123456'))
    await act(async () => {
      input.form!.requestSubmit()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('a code that fits none of them is refused', async () => {
    mocks.totp = [{ id: 't1' }, { id: 't2' }]
    mocks.goodApp = 'other'
    await render()
    const input = document.querySelector('input[autocomplete="one-time-code"]') as HTMLInputElement
    act(() => type(input, '123456'))
    await act(async () => {
      input.form!.requestSubmit()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(reload).not.toHaveBeenCalled()
    expect(q('sign-in-second-step')!.textContent).toMatch(/did not work/)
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

describe('SecondStepGate: no signed-in page mounts, and so none reads, before the step is settled', () => {
  const read = vi.fn()
  function Page() {
    useEffect(() => void read(), [])
    return createElement('p', { 'data-testid': 'page' }, 'reports')
  }
  const tree = () =>
    createElement(
      MemoryRouter,
      { initialEntries: ['/reports'] },
      createElement(SignInSecondStepHost, null, createElement(SecondStepGate, { fallback: createElement('p', { 'data-testid': 'waiting' }), children: createElement(Page) })),
    )
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  beforeEach(() => read.mockReset())

  it('keeps the page out while it checks and while the step is owed', async () => {
    act(() => root.render(tree()))
    expect(q('waiting')).not.toBeNull()
    expect(q('page')).toBeNull()
    await settle()
    expect(q('sign-in-second-step')).not.toBeNull()
    expect(q('page')).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('mounts it for a two-step session, an account with no factor, and before sign-in', async () => {
    for (const set of [
      () => (mocks.aal = { currentLevel: 'aal2', nextLevel: 'aal2' }),
      () => (mocks.aal = { currentLevel: 'aal1', nextLevel: 'aal1' }),
      () => (mocks.user = null),
    ]) {
      set()
      act(() => root.unmount())
      root = createRoot(host)
      await act(async () => root.render(tree()))
      await settle()
      expect(q('page')).not.toBeNull()
    }
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('a person who signs in on an open tab waits from the very first render', async () => {
    mocks.user = null
    await act(async () => root.render(tree()))
    expect(q('page')).not.toBeNull()
    mocks.user = { id: 'u1' }
    act(() => root.render(tree()))
    expect(q('page')).toBeNull()
    await settle()
    expect(q('page')).toBeNull()
    expect(q('sign-in-second-step')).not.toBeNull()
  })

  it('never leaves a person on an empty page: when the check fails the page mounts and the API decides', async () => {
    mocks.aalError = new Error('offline')
    await act(async () => root.render(tree()))
    await settle()
    expect(q('page')).not.toBeNull()
  })

  it('a check that never answers: a plain line after a second, then the page mounts and the API decides', async () => {
    vi.useFakeTimers()
    mocks.aalNever = true
    await act(async () => root.render(tree()))
    expect(q('waiting')).not.toBeNull()
    expect(q('second-step-slow')).toBeNull()
    await act(async () => vi.advanceTimersByTime(SLOW_AFTER_MS))
    expect(q('second-step-slow')!.textContent).toMatch(/Checking how you signed in/)
    expect(q('page')).toBeNull()
    await act(async () => vi.advanceTimersByTime(CHECK_LIMIT_MS - SLOW_AFTER_MS))
    await settle()
    expect(q('page')).not.toBeNull()
    expect(q('second-step-slow')).toBeNull()
    expect(q('sign-in-second-step')).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('a quick answer shows no line', async () => {
    vi.useFakeTimers()
    await act(async () => root.render(tree()))
    await settle()
    await act(async () => vi.advanceTimersByTime(CHECK_LIMIT_MS * 2))
    expect(q('second-step-slow')).toBeNull()
    expect(q('sign-in-second-step')).not.toBeNull()
  })

  it('every signed-in route of the console sits inside it', () => {
    const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8')
    for (const route of ['ProtectedRoute', 'TesterRoute']) {
      const body = app.slice(app.indexOf(`function ${route}(`), app.indexOf('\n}', app.indexOf(`function ${route}(`)))
      expect(body, route).toContain('return <SecondStepGate')
      expect(body, route).not.toContain('return <>{children}</>')
    }
    for (const page of ['<AcceptInvitePage />', '<IntegrationsRouteGate />', '<RouteViewTracker />']) {
      const at = app.indexOf(page)
      expect(app.lastIndexOf('<SecondStepGate', at), page).toBeGreaterThan(app.lastIndexOf('</SecondStepGate>', at))
    }
  })
})
