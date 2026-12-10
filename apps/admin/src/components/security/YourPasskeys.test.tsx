/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/security/YourPasskeys.test.tsx
 * PURPOSE: Settings › Security, "Your authenticator app" (R4-2, 2026-12-10): each factor says
 *          whether it counts as the person yet; a new one shows "If it was not you, remove it"; the
 *          emailed link (`?confirm-factor=<token>`) is sent once and taken out of the address.
 *          Where passkeys are not offered (hosted) it leads with "Add an authenticator app" and
 *          never offers a passkey; a passkey Supabase Auth refuses hides the button. There is no
 *          sign-in setting: asking right after sign-in is the behaviour (the owner's decision).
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
  passkeys: true,
  sync: vi.fn(async () => {}),
  reads: 0,
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(), syncAccessToken: mocks.sync, supabase: { auth: { mfa: {} } } }))
// The real enrolment talks to Supabase Auth; this stands in for "scanned, and the first code passed".
vi.mock('./TwoStepSetup', async () => {
  const { createElement: h } = await import('react')
  return { TwoStepEnrol: ({ onDone }: { onDone: () => void }) => h('button', { type: 'button', 'data-testid': 'enrol-done', onClick: onDone }, 'Turn on') }
})
vi.mock('../../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: vi.fn(async () => {
    mocks.reads += 1
    return {
      ok: true,
      status: {
        factors: mocks.factors,
        hasFactor: mocks.factors.length > 0,
        canProve: mocks.factors.some((f) => f.counts),
        pending: mocks.factors.filter((f) => !f.counts),
        windowSeconds: 120,
        alertsSent: 0,
        passkeys: mocks.passkeys,
        agent: false,
      },
    }
  }),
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
  mocks.passkeys = true
  mocks.sync.mockClear()
  mocks.reads = 0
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

  it('says what is off without an authenticator app', async () => {
    mocks.factors = []
    mocks.passkeys = false
    await render()
    expect(q('your-passkeys-empty')!.textContent).toContain('No authenticator app yet.')
  })

  it('the emailed link confirms once, says so, and leaves the address', async () => {
    await render(`/settings?tab=security&confirm-factor=${TOKEN}`)
    // StrictMode runs effects twice: still one request.
    expect(mocks.confirmFactor).toHaveBeenCalledTimes(1)
    expect(mocks.confirmFactor).toHaveBeenCalledWith(TOKEN)
    expect(q('your-passkeys-message')!.textContent).toBe('Confirmed. It counts as you now.')
    expect(search).toBe('?tab=security')
  })

  it('an incomplete link is never sent', async () => {
    await render('/settings?tab=security&confirm-factor=abc')
    expect(mocks.confirmFactor).not.toHaveBeenCalled()
    expect(q('your-passkeys-message')!.textContent).toContain('That link is not complete.')
    expect(search).toBe('?tab=security')
  })

  it('where passkeys are not offered: leads with the authenticator app, never a passkey, and no sign-in setting', async () => {
    mocks.factors = [key({ id: 't1', type: 'totp', name: null })]
    mocks.passkeys = false
    await render()
    expect(host.querySelector('h2')!.textContent).toBe('Your authenticator app')
    expect(q('your-passkeys-add-app')!.textContent).toContain('Add an authenticator app')
    expect(q('your-passkeys-add')).toBeNull()
    expect(host.textContent).not.toMatch(/passkey/i)
    expect(host.textContent).not.toContain('right after I sign in')
    expect(host.querySelector('input[type="checkbox"]')).toBeNull()
  })

  it('"Add an authenticator app" runs the QR-code enrolment, then says when the app counts', async () => {
    mocks.passkeys = false
    mocks.factors = []
    await render()
    await act(async () => q('your-passkeys-add-app')!.click())
    await settle()
    expect(q('your-passkeys-enrol')).not.toBeNull()
    const readsBefore = mocks.reads
    mocks.factors = [key({ id: 't1', type: 'totp', name: null, counts: false })]
    await act(async () => q('enrol-done')!.click())
    await settle()
    expect(mocks.sync).toHaveBeenCalled()
    expect(mocks.reads).toBeGreaterThan(readsBefore)
    expect(q('your-passkeys-enrol')).toBeNull()
    expect(q('your-passkeys-message')!.textContent).toBe(
      'Authenticator app added. It counts once you confirm it from the email Mushi Mushi sends you, or in 24 hours.',
    )
    expect(q('your-passkeys-notice')!.textContent).toContain('A new authenticator app was added on')
  })

  it('offers "Add a passkey" where passkeys are offered, and hides it once Supabase Auth refuses one', async () => {
    await render()
    expect(host.querySelector('h2')!.textContent).toBe('Your passkeys and authenticator apps')
    mocks.addPasskey.mockResolvedValueOnce({ ok: false, error: 'Passkeys are not available here. Use an authenticator app.', unavailable: true })
    await act(async () => q('your-passkeys-add')!.click())
    await settle()
    expect(q('your-passkeys-message')!.textContent).toBe('Passkeys are not available here. Use an authenticator app.')
    expect(q('your-passkeys-add')).toBeNull()
    expect(q('your-passkeys-add-app')).not.toBeNull()
  })
})
