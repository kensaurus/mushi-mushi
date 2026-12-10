/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/security/VerifyItsYouDialog.test.tsx
 * PURPOSE: "Verify it's you" (review r4 R4-2): the dialog lists every item the check covers before
 *          the prompt; with nothing to verify with it leads with "Add an authenticator app" and
 *          offers no way on (the new app never counts at once); a new factor says when it counts;
 *          a gate has no "Save without verifying"; a passed check sends the request with the proof.
 *          Where passkeys are not offered (hosted) it never says passkey. An agent's own account
 *          is told a person decides, with no prompt; off a gate it may "Save as the agent".
 */

import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonFactor, PersonProofStatus, ProofAnswer, ProofAsk } from '../../lib/personProof'

const state = vi.hoisted(() => ({
  status: null as PersonProofStatus | null,
  verify: vi.fn(),
  sync: vi.fn(async () => {}),
  reads: 0,
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(), syncAccessToken: state.sync, supabase: { auth: { mfa: {} } } }))
vi.mock('../../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: vi.fn(async () => {
    state.reads += 1
    return { ok: true, status: state.status }
  }),
  verifyItsYou: state.verify,
}))
// The real enrolment talks to Supabase Auth; this stands in for "scanned, and the first code passed".
vi.mock('./TwoStepSetup', async () => {
  const { createElement: h } = await import('react')
  return { TwoStepEnrol: ({ onDone }: { onDone: () => void }) => h('button', { type: 'button', 'data-testid': 'enrol-done', onClick: onDone }, 'Turn on') }
})

import { VerifyItsYouDialog, useVerifyItsYou } from './VerifyItsYouDialog'
import { withPersonProof } from '../../lib/personProof'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const passkey = (over: Partial<PersonFactor> = {}): PersonFactor => ({
  id: 'f1',
  type: 'webauthn',
  name: 'Laptop',
  createdAt: '2026-12-01T00:00:00Z',
  alertedAt: '2026-12-01T00:00:00Z',
  confirmedAt: null,
  counts: true,
  ...over,
})
const statusOf = (factors: PersonFactor[], over: Partial<PersonProofStatus> = {}): PersonProofStatus => ({
  factors,
  hasFactor: factors.length > 0,
  canProve: factors.some((f) => f.counts),
  pending: factors.filter((f) => !f.counts),
  windowSeconds: 120,
  alertsSent: 0,
  // A server that offers passkeys, unless a test says otherwise (hosted: false).
  passkeys: true,
  agent: false,
  ...over,
})

const GATE: ProofAsk = { title: "Verify it's you: 2 held fixes are fine", action: 'decide held fixes', items: ['Fix #1414: Sign-in loops', 'Fix #1416: Totals off by one'], gate: true }

let host: HTMLDivElement
let root: Root
const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  state.status = statusOf([passkey()])
  state.verify.mockReset().mockResolvedValue({ ok: true })
  state.sync.mockClear()
  state.reads = 0
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function renderDialog(request: ProofAsk, onDone: (a: ProofAnswer) => void = vi.fn()) {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(VerifyItsYouDialog, { request, onDone }))))
  await settle()
}

describe('VerifyItsYouDialog', () => {
  it('lists every item the check covers before the prompt', async () => {
    await renderDialog(GATE)
    const items = [...q('verify-its-you-items')!.querySelectorAll('li')].map((li) => li.textContent)
    expect(items).toEqual(['Fix #1414: Sign-in loops', 'Fix #1416: Totals off by one'])
    const go = q('verify-its-you-go')!
    expect(go.textContent).toContain('Verify with your passkey')
    // The list comes first in the page, the prompt after it.
    expect(q('verify-its-you-items')!.compareDocumentPosition(go) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('with nothing to verify with: leads with "Add an authenticator app" and offers no way on', async () => {
    state.status = statusOf([], { passkeys: false })
    await renderDialog(GATE)
    expect(q('verify-its-you-no-factor')!.textContent).toContain('Add an authenticator app to decide held fixes.')
    expect(q('verify-its-you-no-factor')!.textContent).toContain('It counts once you confirm it from the email Mushi Mushi sends, or after 24 hours.')
    expect(q('verify-its-you-add-app')!.textContent).toContain('Add an authenticator app')
    expect(q('verify-its-you-settings')!.getAttribute('href')).toBe('/settings?tab=security')
    expect(q('verify-its-you')!.textContent).not.toMatch(/passkey/i)
    expect(q('verify-its-you-go')).toBeNull()
    expect(q('verify-its-you-skip')).toBeNull()
  })

  it('an app added in the dialog never counts at once: the status is read again and says when it will', async () => {
    state.status = statusOf([], { passkeys: false })
    const onDone = vi.fn()
    await renderDialog(GATE, onDone)
    await act(async () => q('verify-its-you-add-app')!.click())
    await settle()
    const readsBefore = state.reads
    state.status = statusOf([passkey({ id: 't1', type: 'totp', counts: false })], { passkeys: false })
    await act(async () => q('enrol-done')!.click())
    await settle()
    expect(state.sync).toHaveBeenCalled()
    expect(state.reads).toBe(readsBefore + 1)
    expect(q('verify-its-you-pending')!.textContent).toContain('Your authenticator app is new.')
    expect(q('verify-its-you-go')).toBeNull()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('a new passkey says when it counts, and offers no check yet', async () => {
    state.status = statusOf([passkey({ counts: false })])
    await renderDialog(GATE)
    expect(q('verify-its-you-pending')!.textContent).toContain(
      'It counts 24 hours after Mushi Mushi emailed you about it, or as soon as you confirm it from that email.',
    )
    expect(q('verify-its-you-go')).toBeNull()
  })

  it('a gate has no "Save without verifying"; anything else has it, saved but not counted', async () => {
    await renderDialog(GATE)
    expect(q('verify-its-you-skip')).toBeNull()
    expect(document.body.textContent).not.toContain('Save without verifying')

    const onDone = vi.fn()
    await renderDialog({ ...GATE, gate: false }, onDone)
    expect(document.body.textContent).toContain('it is saved, but not counted as yours')
    await act(async () => q('verify-its-you-skip')!.click())
    expect(onDone).toHaveBeenCalledWith('unverified')
  })

  it('an authenticator app asks for its 6-digit code', async () => {
    state.status = statusOf([passkey({ id: 't1', type: 'totp' })])
    await renderDialog(GATE)
    expect(q('verify-its-you-code')).not.toBeNull()
    expect((q('verify-its-you-go') as HTMLButtonElement).disabled).toBe(true)
  })

  it('where passkeys are not offered: the code from the authenticator app, and no passkey words', async () => {
    state.status = statusOf([passkey(), passkey({ id: 't1', type: 'totp' })], { passkeys: false })
    await renderDialog(GATE)
    expect(q('verify-its-you')!.textContent).toContain('Use the 6-digit code from your authenticator app')
    expect(q('verify-its-you-code')).not.toBeNull()
    expect(q('verify-its-you-go')!.textContent).toContain('Verify')
    expect(document.body.textContent).not.toMatch(/passkey/i)
  })

  it("an agent's own account: a person decides; a gate has no way on", async () => {
    state.status = statusOf([passkey({ id: 't1', type: 'totp' })], { passkeys: false, agent: true })
    await renderDialog(GATE)
    expect(q('verify-its-you-agent')!.textContent).toBe("This account is an agent's. A person decides this.")
    expect(q('verify-its-you-code')).toBeNull()
    expect(q('verify-its-you-go')).toBeNull()
    expect(q('verify-its-you-skip')).toBeNull()
    expect(q('verify-its-you-save-as-agent')).toBeNull()
    expect(q('verify-its-you-add-app')).toBeNull()
  })

  it("an agent's own account off a gate: one way on, saved as the agent (no proof)", async () => {
    state.status = statusOf([], { passkeys: false, agent: true })
    const onDone = vi.fn()
    await renderDialog({ ...GATE, gate: false }, onDone)
    expect(q('verify-its-you-skip')).toBeNull()
    expect(document.body.textContent).not.toContain('Save without verifying')
    await act(async () => q('verify-its-you-save-as-agent')!.click())
    expect(onDone).toHaveBeenCalledWith('unverified')
  })

  it('a failed check stays open and says why', async () => {
    state.verify.mockResolvedValueOnce({ ok: false, error: 'The passkey check was cancelled or timed out. Try again.' })
    const onDone = vi.fn()
    await renderDialog(GATE, onDone)
    await act(async () => q('verify-its-you-go')!.click())
    await settle()
    expect(q('verify-its-you-error')!.textContent).toBe('The passkey check was cancelled or timed out. Try again.')
    expect(onDone).not.toHaveBeenCalled()
  })
})

describe('useVerifyItsYou with withPersonProof', () => {
  function Harness({ run }: { run: (proof: boolean) => Promise<{ ok: boolean }> }) {
    const { ask, dialog } = useVerifyItsYou()
    const [out, setOut] = useState('')
    return createElement(
      'div',
      null,
      createElement('button', { type: 'button', 'data-testid': 'go', onClick: () => void withPersonProof(ask, GATE, run).then((r) => setOut(r === null ? 'cancelled' : r.ok ? 'done' : 'refused')) }, 'Decide'),
      createElement('span', { 'data-testid': 'out' }, out),
      dialog,
    )
  }

  it('a passed check runs the request with the proof', async () => {
    const run = vi.fn(async () => ({ ok: true }))
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Harness, { run }))))
    await act(async () => q('go')!.click())
    await settle()
    expect(run).not.toHaveBeenCalled()
    await act(async () => q('verify-its-you-go')!.click())
    await settle()
    expect(state.verify).toHaveBeenCalledWith(expect.objectContaining({ id: 'f1', type: 'webauthn' }), undefined)
    expect(run.mock.calls).toEqual([[true]])
    expect(q('out')!.textContent).toBe('done')
    expect(q('verify-its-you')).toBeNull()
  })

  it('Cancel sends nothing', async () => {
    const run = vi.fn(async () => ({ ok: true }))
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Harness, { run }))))
    await act(async () => q('go')!.click())
    await settle()
    await act(async () => q('verify-its-you-cancel')!.click())
    await settle()
    expect(run).not.toHaveBeenCalled()
    expect(q('out')!.textContent).toBe('cancelled')
  })
})
