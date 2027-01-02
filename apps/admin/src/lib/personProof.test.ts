/**
 * FILE: apps/admin/src/lib/personProof.test.ts
 * PURPOSE: "Verify it's you" (review r4 R4-2): which factor the check uses, how a refusal for want
 *          of a person's proof is recognised (its code, or a merge gate's list), the check through
 *          Supabase Auth MFA (a passkey must verify the user; the session token is read again),
 *          and withPersonProof's order: ask, send, and send again once on a stale or used check.
 *          Words follow what the server offers (authenticator app where passkeys are not offered);
 *          an agent's own account (AGENT_ACCOUNT) is a final answer, never a proof request.
 */

import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  authenticate: vi.fn(),
  register: vi.fn(),
  challengeAndVerify: vi.fn(),
  unenroll: vi.fn(),
  syncAccessToken: vi.fn(async () => {}),
  apiFetch: vi.fn(),
}))
vi.mock('./supabase', () => ({
  apiFetch: auth.apiFetch,
  syncAccessToken: auth.syncAccessToken,
  supabase: {
    auth: {
      mfa: {
        webauthn: { authenticate: auth.authenticate, register: auth.register },
        challengeAndVerify: auth.challengeAndVerify,
        unenroll: auth.unenroll,
      },
    },
  },
}))

import {
  addPasskey,
  checkWords,
  claimBatchProof,
  confirmFactor,
  factorStateWords,
  isAgentAccountRefusal,
  isFactorConfirmToken,
  isPersonProofRequired,
  passkeysOn,
  pickProofFactor,
  proofReasonOf,
  proofReasonWords,
  readPersonProofStatus,
  verifyItsYou,
  withPersonProof,
  type AskForProof,
  type PersonFactor,
  type ProofAsk,
  type ProofResult,
} from './personProof'
import { coerceApiResult } from './apiEnvelope'
import { NO_ANSWER, NOT_SENT } from './connection'

const factor = (over: Partial<PersonFactor> = {}): PersonFactor => ({
  id: 'f1',
  type: 'webauthn',
  name: 'Laptop',
  createdAt: '2026-12-01T00:00:00Z',
  alertedAt: '2026-12-01T00:00:00Z',
  confirmedAt: null,
  counts: true,
  ...over,
})

const REQ: ProofAsk = { title: "Verify it's you", action: 'decide held fixes', items: ['Fix #1'], gate: true }
const refused = (reason?: string): ProofResult => ({ ok: false, error: { code: 'PERSON_PROOF_REQUIRED', message: 'Verify it is you.', ...(reason ? { reason } : {}) } })

beforeEach(() => {
  for (const f of Object.values(auth)) f.mockReset()
  auth.syncAccessToken.mockResolvedValue(undefined)
})

describe('pickProofFactor', () => {
  it('prefers a passkey that counts, then an authenticator app that counts, else none', () => {
    const totp = factor({ id: 't', type: 'totp' })
    const newKey = factor({ id: 'new', counts: false })
    expect(pickProofFactor([totp, factor({ id: 'k' })])?.id).toBe('k')
    expect(pickProofFactor([newKey, totp])?.id).toBe('t')
    expect(pickProofFactor([newKey, factor({ id: 't2', type: 'totp', counts: false })])).toBeNull()
    expect(pickProofFactor([])).toBeNull()
  })

  it('where passkeys are not offered, only an authenticator app that counts', () => {
    const totp = factor({ id: 't', type: 'totp' })
    expect(pickProofFactor([factor({ id: 'k' }), totp], false)?.id).toBe('t')
    expect(pickProofFactor([factor({ id: 'k' })], false)).toBeNull()
  })
})

describe('words that follow what the server offers', () => {
  it('names the authenticator app alone where passkeys are not offered', () => {
    expect(checkWords(false)).toBe('authenticator app')
    expect(checkWords(true)).toBe('passkey or authenticator app')
    expect(proofReasonWords('no_factor')).toBe('You have no authenticator app that counts yet.')
    expect(proofReasonWords('factor_new')).toMatch(/^Your authenticator app is new\./)
    expect(proofReasonWords('no_factor', true)).toBe('You have no passkey or authenticator app that counts yet.')
  })

  it("says an agent's own account is an agent's, never that the check was old", () => {
    expect(proofReasonWords('agent_account')).toBe("This account is an agent's. A person decides this.")
  })
})

describe('isPersonProofRequired and proofReasonOf', () => {
  it('recognises the code, with its reason', () => {
    expect(isPersonProofRequired(refused('proof_used'))).toBe(true)
    expect(proofReasonOf(refused('proof_used'))).toBe('proof_used')
    expect(proofReasonOf(refused('something_else'))).toBeNull()
  })

  it('recognises a merge gate refusal whose only gate is the proof, never one with other gates', () => {
    const onlyProof: ProofResult = { ok: false, error: { code: 'CI_FAILED', message: 'x' }, data: { gates: [{ code: 'PERSON_PROOF_REQUIRED' }] } }
    const mixed: ProofResult = { ok: false, error: { code: 'CI_FAILED', message: 'x' }, data: { gates: [{ code: 'CI_FAILED' }, { code: 'PERSON_PROOF_REQUIRED' }] } }
    expect(isPersonProofRequired(onlyProof)).toBe(true)
    expect(isPersonProofRequired(mixed)).toBe(false)
    expect(isPersonProofRequired({ ok: true })).toBe(false)
    expect(isPersonProofRequired({ ok: false, error: { code: 'FORBIDDEN', message: 'no' } })).toBe(false)
  })

  it("an agent's own account is never a proof request, as a code or a merge gate", () => {
    const agent: ProofResult = { ok: false, error: { code: 'AGENT_ACCOUNT', reason: 'agent_account', message: "A person decides held fixes; this account is an agent's." } }
    const gate: ProofResult = { ok: false, error: { code: 'AGENT_ACCOUNT', message: 'x' }, data: { gates: [{ code: 'AGENT_ACCOUNT' }] } }
    expect(isAgentAccountRefusal(agent)).toBe(true)
    expect(isAgentAccountRefusal(gate)).toBe(true)
    expect(isPersonProofRequired(agent)).toBe(false)
    expect(isPersonProofRequired(gate)).toBe(false)
    expect(isAgentAccountRefusal(refused('not_fresh'))).toBe(false)
  })

  it('the API envelope keeps the refusal reason', () => {
    const res = coerceApiResult({ ok: false, error: { code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh', message: 'Verify it is you.' } })
    expect(res.error).toEqual({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh', message: 'Verify it is you.' })
  })
})

describe('words and the confirm link', () => {
  it('says when a factor counts', () => {
    expect(factorStateWords(factor())).toBe('Counts as you')
    expect(factorStateWords(factor({ counts: false, alertedAt: null }))).toBe('Counts 24 hours after Mushi Mushi emails you about it')
    expect(factorStateWords(factor({ counts: false, alertedAt: '2026-12-10T10:00:00Z' }))).toMatch(/^Counts from /)
  })

  it('takes only a 64-hex token', () => {
    expect(isFactorConfirmToken('a'.repeat(64))).toBe(true)
    expect(isFactorConfirmToken('a'.repeat(63))).toBe(false)
    expect(isFactorConfirmToken('z'.repeat(64))).toBe(false)
    expect(isFactorConfirmToken(null)).toBe(false)
  })

  it('confirms through the account route', async () => {
    auth.apiFetch.mockResolvedValueOnce({ ok: true, data: { factorId: 'f9' } })
    expect(await confirmFactor('A'.repeat(64))).toEqual({ ok: true, factorId: 'f9' })
    expect(auth.apiFetch).toHaveBeenCalledWith('/v1/admin/me/person-proof/confirm', { method: 'POST', scope: 'none', body: JSON.stringify({ token: 'a'.repeat(64) }) })
  })

  it('reads the status never from a cache', async () => {
    auth.apiFetch.mockResolvedValueOnce({ ok: true, data: { factors: [factor()], hasFactor: true, canProve: true, pending: [], windowSeconds: 120, alertsSent: 0 } })
    const res = await readPersonProofStatus()
    expect(res.ok && res.status.canProve).toBe(true)
    expect(auth.apiFetch).toHaveBeenCalledWith('/v1/admin/me/person-proof', { cache: 'no-store', scope: 'none' })
    // An older server sends neither flag: no passkeys, not an agent.
    expect(res.ok && [res.status.passkeys, res.status.agent]).toEqual([false, false])
  })

  it('keeps what the server offers and whether the account is an agent', async () => {
    auth.apiFetch.mockResolvedValueOnce({ ok: true, data: { factors: [], hasFactor: false, canProve: false, pending: [], windowSeconds: 120, alertsSent: 0, passkeys: true, agent: true } })
    const res = await readPersonProofStatus()
    expect(res.ok && [res.status.passkeys, res.status.agent]).toEqual([true, true])
  })
})

describe('the check through Supabase Auth', () => {
  it('a passkey must verify the user, and the next request uses the new session token', async () => {
    auth.authenticate.mockResolvedValueOnce({ data: {}, error: null })
    expect(await verifyItsYou({ id: 'f1', type: 'webauthn' })).toEqual({ ok: true })
    expect(auth.authenticate).toHaveBeenCalledWith({ factorId: 'f1' }, { userVerification: 'required' })
    expect(auth.syncAccessToken).toHaveBeenCalled()
  })

  it('an authenticator app takes a 6-digit code', async () => {
    expect(await verifyItsYou({ id: 't', type: 'totp' }, '12')).toEqual({ ok: false, error: 'Enter the 6-digit code from your authenticator app.' })
    auth.challengeAndVerify.mockResolvedValueOnce({ data: {}, error: null })
    expect(await verifyItsYou({ id: 't', type: 'totp' }, '123 456')).toEqual({ ok: true })
    expect(auth.challengeAndVerify).toHaveBeenCalledWith({ factorId: 't', code: '123456' })
  })

  it('without an answer it does not call the code or the passkey wrong', async () => {
    const lost = new AuthRetryableFetchError('Failed to fetch', 0)
    auth.challengeAndVerify.mockResolvedValueOnce({ data: null, error: lost })
    expect(await verifyItsYou({ id: 't', type: 'totp' }, '123456')).toEqual({ ok: false, error: NO_ANSWER })
    auth.authenticate.mockResolvedValueOnce({ data: null, error: lost })
    expect(await verifyItsYou({ id: 'f1', type: 'webauthn' })).toEqual({ ok: false, error: NO_ANSWER })
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    auth.challengeAndVerify.mockResolvedValueOnce({ data: null, error: lost })
    expect(await verifyItsYou({ id: 't', type: 'totp' }, '123456')).toEqual({ ok: false, error: NOT_SENT })
    offline.mockRestore()
  })

  it('a code the server refused is still called wrong', async () => {
    auth.challengeAndVerify.mockResolvedValueOnce({ data: null, error: new AuthApiError('Invalid TOTP code entered', 422, 'mfa_verification_failed') })
    expect(await verifyItsYou({ id: 't', type: 'totp' }, '123456')).toEqual({ ok: false, error: 'That code did not work. Check the time on your phone and try the newest code.' })
  })

  it('a cancelled passkey prompt says so in plain words and does not count', async () => {
    auth.authenticate.mockResolvedValueOnce({ data: null, error: { name: 'NotAllowedError', message: 'The operation either timed out or was not allowed.' } })
    const out = await verifyItsYou({ id: 'f1', type: 'webauthn' })
    expect(out).toEqual({ ok: false, error: 'The passkey check was cancelled or timed out. Try again.' })
    expect(auth.syncAccessToken).not.toHaveBeenCalled()
  })

  it('adds a passkey that must verify the user', async () => {
    auth.register.mockResolvedValueOnce({ data: {}, error: null })
    expect(await addPasskey('Laptop')).toEqual({ ok: true })
    expect(auth.register).toHaveBeenCalledWith({ friendlyName: 'Laptop' }, { authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' } })
  })

  it('a server that refuses passkeys (hosted 422) turns them off for the session, in plain words', async () => {
    expect(passkeysOn({ passkeys: true })).toBe(true)
    auth.register.mockResolvedValueOnce({ data: null, error: { status: 422, message: 'Enabling of MFA with WebAuthn not currently supported' } })
    expect(await addPasskey('Laptop')).toEqual({ ok: false, error: 'Passkeys are not available here. Use an authenticator app.', unavailable: true })
    expect(passkeysOn({ passkeys: true })).toBe(false)
    expect(passkeysOn({ passkeys: false })).toBe(false)
  })
})

describe('withPersonProof', () => {
  it('asks first, then sends with the proof', async () => {
    const ask = vi.fn<AskForProof>(async () => 'verified')
    const run = vi.fn(async () => ({ ok: true }))
    expect(await withPersonProof(ask, REQ, run)).toEqual({ ok: true })
    expect(ask).toHaveBeenCalledWith(REQ)
    expect(run.mock.calls).toEqual([[true]])
  })

  it('sends nothing when the person cancels, and without the proof when they save without it', async () => {
    const run = vi.fn(async () => ({ ok: true }))
    expect(await withPersonProof(async () => 'cancelled', REQ, run)).toBeNull()
    expect(run).not.toHaveBeenCalled()
    await withPersonProof(async () => 'unverified', { ...REQ, gate: false }, run)
    expect(run.mock.calls).toEqual([[false]])
  })

  it('upfront: false sends without proof first, and asks only when the server refuses for it', async () => {
    const ask = vi.fn<AskForProof>(async () => 'verified')
    const run = vi.fn(async (proof: boolean) => (proof ? { ok: true } : refused('not_fresh')))
    expect(await withPersonProof(ask, { ...REQ, gate: false }, run, { upfront: false })).toEqual({ ok: true })
    expect(run.mock.calls).toEqual([[false], [true]])
    // The dialog shows the server's words and is a gate there.
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ gate: true, message: 'Verify it is you.' }))

    const plain = vi.fn(async () => ({ ok: true }))
    const notAsked = vi.fn()
    await withPersonProof(notAsked, REQ, plain, { upfront: false })
    expect(notAsked).not.toHaveBeenCalled()
  })

  it('a stale check: reads the token again and sends once more without a new prompt', async () => {
    const ask = vi.fn<AskForProof>(async () => 'verified')
    const run = vi.fn().mockResolvedValueOnce(refused('not_fresh')).mockResolvedValueOnce({ ok: true })
    expect(await withPersonProof(ask, REQ, run)).toEqual({ ok: true })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(auth.syncAccessToken).toHaveBeenCalled()
    expect(run.mock.calls).toEqual([[true], [true]])
  })

  it('a used check: asks once more, with the server words', async () => {
    const ask = vi.fn<AskForProof>(async () => 'verified')
    const run = vi.fn().mockResolvedValueOnce(refused('proof_used')).mockResolvedValueOnce({ ok: true })
    expect(await withPersonProof(ask, REQ, run)).toEqual({ ok: true })
    expect(ask).toHaveBeenCalledTimes(2)
    expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Verify it is you.' }))
  })

  it("an agent's own account is a final answer: never asked about, never sent again", async () => {
    const agent: ProofResult = { ok: false, error: { code: 'AGENT_ACCOUNT', reason: 'agent_account', message: "A person merges a high-risk fix; this account is an agent's." } }
    const ask = vi.fn<AskForProof>(async () => 'verified')
    const run = vi.fn(async () => agent)
    expect(await withPersonProof(ask, REQ, run, { upfront: false })).toEqual(agent)
    expect(ask).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledTimes(1)

    ask.mockClear()
    run.mockClear()
    expect(await withPersonProof(ask, REQ, run)).toEqual(agent)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(run.mock.calls).toEqual([[true]])
    expect(auth.syncAccessToken).not.toHaveBeenCalled()
  })

  it('never loops: a check refused again is returned as it is', async () => {
    const ask = vi.fn<AskForProof>(async () => 'verified')
    const run = vi.fn(async () => refused('factor_new'))
    expect(await withPersonProof(ask, REQ, run)).toEqual(refused('factor_new'))
    expect(ask).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('claimBatchProof', () => {
  it('posts the listed items once and returns the proof id', async () => {
    auth.apiFetch.mockResolvedValueOnce({ ok: true, data: { proofId: 'p-9', items: ['a', 'b'] } })
    expect(await claimBatchProof('merge_batch', ['a', 'b'])).toEqual({ ok: true, proofId: 'p-9' })
    const [path, opts] = auth.apiFetch.mock.calls.at(-1)! as [string, { method: string; body: string }]
    expect(path).toBe('/v1/admin/me/person-proof/batch')
    expect(JSON.parse(opts.body)).toEqual({ purpose: 'merge_batch', items: ['a', 'b'] })
  })
  it('passes the server\'s refusal words through', async () => {
    auth.apiFetch.mockResolvedValueOnce({ ok: false, error: { code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh', message: "Verify it's you with your passkey to do this." } })
    expect(await claimBatchProof('merge_batch', ['a'])).toEqual({ ok: false, error: "Verify it's you with your passkey to do this." })
  })
})
