/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/security/YourPasskeys.test.tsx
 * PURPOSE: Settings › Security, "Your passkeys" (R4-2, 2026-12-10): each passkey says whether it
 *          counts as the person yet; a new one shows "If it was not you, remove it"; the emailed
 *          link (`?confirm-factor=<token>`) is sent once and taken out of the address.
 */

import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonFactor } from '../../lib/personProof'

const mocks = vi.hoisted(() => ({
  factors: [] as PersonFactor[],
  confirmFactor: vi.fn(),
  removeFactor: vi.fn(),
  addPasskey: vi.fn(),
  atSignIn: false,
  setAtSignIn: vi.fn(),
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(), syncAccessToken: vi.fn(async () => {}), supabase: { auth: { mfa: {} } } }))
vi.mock('../../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: vi.fn(async () => ({
    ok: true,
    status: {
      factors: mocks.factors,
      hasFactor: mocks.factors.length > 0,
      canProve: mocks.factors.some((f) => f.counts),
      pending: mocks.factors.filter((f) => !f.counts),
      windowSeconds: 120,
      alertsSent: 0,
      requireMfaAtSignIn: mocks.atSignIn,
    },
  })),
  setRequireMfaAtSignIn: mocks.setAtSignIn,
  confirmFactor: mocks.confirmFactor,
  removeFactor: mocks.removeFactor,
  addPasskey: mocks.addPasskey,
}))

import { YourPasskeys } from './YourPasskeys'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TOKEN = 'ab'.repeat(32)
const key = (over: Partial<PersonFactor> = {}): PersonFactor => ({
  id: 'f1',
  type: 'webauthn',
  name: 'Laptop',
  createdAt: '2026-12-01T00:00:00Z',
  alertedAt: '2026-12-01T00:00:00Z',
  confirmedAt: null,
  counts: true,
  ...over,
})

let host: HTMLDivElement
let root: Root
let search = ''
function Where() {
  search = useLocation().search
  return null
}
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

beforeEach(() => {
  mocks.factors = [key()]
  mocks.confirmFactor.mockReset().mockResolvedValue({ ok: true, factorId: 'f2' })
  mocks.removeFactor.mockReset().mockResolvedValue({ ok: true })
  mocks.addPasskey.mockReset().mockResolvedValue({ ok: true })
  mocks.atSignIn = false
  mocks.setAtSignIn.mockReset().mockResolvedValue({ ok: true, data: { requireMfaAtSignIn: true } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(url = '/settings?tab=security') {
  await act(async () =>
    root.render(createElement(StrictMode, null, createElement(MemoryRouter, { initialEntries: [url] }, createElement(YourPasskeys), createElement(Where)))),
  )
  await settle()
}

describe('YourPasskeys', () => {
  it('lists each passkey and whether it counts as you', async () => {
    mocks.factors = [key(), key({ id: 'f2', type: 'totp', name: null, counts: false, alertedAt: null })]
    await render()
    const rows = [...host.querySelectorAll('[data-testid="your-passkeys-row"]')]
    expect(rows.map((r) => r.getAttribute('data-counts'))).toEqual(['yes', 'no'])
    expect(rows[0]!.textContent).toContain('Counts as you')
    expect(rows[1]!.textContent).toContain('Counts 24 hours after Mushi Mushi emails you about it')
  })

  it('a new passkey shows "If it was not you, remove it", and Remove removes it', async () => {
    mocks.factors = [key({ counts: false })]
    await render()
    expect(q('your-passkeys-notice')!.textContent).toContain('A new passkey was added on')
    expect(q('your-passkeys-notice')!.textContent).toContain('If it was not you, remove it.')
    const remove = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Remove'))!
    await act(async () => remove.click())
    await settle()
    expect(mocks.removeFactor).toHaveBeenCalledWith('f1')
  })

  it('says what is off without a passkey', async () => {
    mocks.factors = []
    await render()
    expect(q('your-passkeys-empty')!.textContent).toContain('No passkey yet.')
  })

  it('the emailed link confirms once, says so, and leaves the address', async () => {
    await render(`/settings?tab=security&confirm-factor=${TOKEN}`)
    // StrictMode runs effects twice: still one request.
    expect(mocks.confirmFactor).toHaveBeenCalledTimes(1)
    expect(mocks.confirmFactor).toHaveBeenCalledWith(TOKEN)
    expect(q('your-passkeys-message')!.textContent).toBe('Confirmed. Your new passkey counts as you now.')
    expect(search).toBe('?tab=security')
  })

  it('an incomplete link is never sent', async () => {
    await render('/settings?tab=security&confirm-factor=abc')
    expect(mocks.confirmFactor).not.toHaveBeenCalled()
    expect(q('your-passkeys-message')!.textContent).toContain('That link is not complete.')
    expect(search).toBe('?tab=security')
  })

  it('"Ask for my passkey right after I sign in": off by default, turned on with one click', async () => {
    await render()
    const box = q('your-passkeys-at-sign-in')!.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(box.checked).toBe(false)
    await act(async () => box.click())
    await settle()
    expect(mocks.setAtSignIn).toHaveBeenCalledWith(true, false)
    expect(q('your-passkeys-message')!.textContent).toContain('asks for your passkey right after you sign in')
  })

  it('is not offered without a passkey', async () => {
    mocks.factors = []
    await render()
    expect(q('your-passkeys-at-sign-in')).toBeNull()
  })
})
