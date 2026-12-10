/**
 * FILE: packages/server/src/__tests__/person-proof.test.ts
 * PURPOSE: R4-2 (lead, on the owner's delegation, 2026-12-10): a person's console decision needs a
 *          fresh Supabase Auth MFA verification (passkey 'mfa/webauthn' or authenticator 'totp', at
 *          most 120 s old, used once). Pure rules, and the claim against a fake database.
 */
import { describe, expect, it } from 'vitest'
import {
  amrOf,
  countsAsPerson,
  freshProofOf,
  isUnverifiedConsole,
  PROOF_ITEMS_MAX,
  PROOF_WINDOW_S,
  proofItems,
  proofOutcomeOf,
  proofRefusalMessage,
  wantsProof,
} from '../../supabase/functions/_shared/person-proof.ts'
import { alertNewFactors, claimPersonProof } from '../../supabase/functions/_shared/person-proof-db.ts'
import { holdState } from '../../supabase/functions/_shared/fold-holds.ts'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const sec = (msAgo: number) => Math.floor((NOW - msAgo) / 1000)

describe('amrOf', () => {
  it('reads the detailed entries and drops anything else', () => {
    expect(amrOf({ amr: [{ method: 'mfa/webauthn', timestamp: 10 }, { method: 'password' }, 'totp', null, { method: 7, timestamp: 1 }] })).toEqual([{ method: 'mfa/webauthn', timestamp: 10 }])
    // RFC 8176 plain strings carry no time: never proof.
    expect(amrOf({ amr: ['totp', 'mfa/webauthn'] })).toEqual([])
    expect(amrOf({})).toEqual([])
    expect(amrOf(null)).toEqual([])
  })
})

describe('freshProofOf', () => {
  it('takes the newest passkey or authenticator entry within the window', () => {
    const amr = [
      { method: 'password', timestamp: sec(1_000) },
      { method: 'totp', timestamp: sec(90_000) },
      { method: 'mfa/webauthn', timestamp: sec(30_000) },
    ]
    expect(freshProofOf(amr, NOW)).toEqual({ method: 'mfa/webauthn', at: sec(30_000) })
  })
  it('is null past the window, and allows only a little clock skew forward', () => {
    expect(freshProofOf([{ method: 'mfa/webauthn', timestamp: sec((PROOF_WINDOW_S + 1) * 1000) }], NOW)).toBeNull()
    expect(freshProofOf([{ method: 'mfa/webauthn', timestamp: sec(PROOF_WINDOW_S * 1000) }], NOW)).not.toBeNull()
    expect(freshProofOf([{ method: 'totp', timestamp: sec(-5_000) }], NOW)).not.toBeNull()
    expect(freshProofOf([{ method: 'totp', timestamp: sec(-60_000) }], NOW)).toBeNull()
  })
  it('never counts a password, a link, a recovery code, a phone code or a first-factor passkey', () => {
    for (const method of ['password', 'otp', 'magiclink', 'oauth', 'mfa/recovery_code', 'mfa/phone', 'passkey', 'mfa/totp', 'anonymous']) {
      expect(freshProofOf([{ method, timestamp: sec(1_000) }], NOW)).toBeNull()
    }
  })
})

describe('proofOutcomeOf', () => {
  it('is ok only with a proof id; any unknown answer is unavailable, never ok', () => {
    expect(proofOutcomeOf({ ok: true, proof_id: 'p1' }, 'totp')).toEqual({ ok: true, proofId: 'p1', method: 'totp' })
    expect(proofOutcomeOf({ ok: true }, 'totp')).toEqual({ ok: false, code: 'unavailable' })
    expect(proofOutcomeOf({ ok: false, code: 'factor_new', factor_created_at: '2026-12-10T00:00:00Z' }, 'totp')).toEqual({ ok: false, code: 'factor_new', factorCreatedAt: '2026-12-10T00:00:00Z' })
    expect(proofOutcomeOf({ ok: false, code: 'weird' }, 'totp')).toEqual({ ok: false, code: 'unavailable' })
    expect(proofOutcomeOf(null, 'totp')).toEqual({ ok: false, code: 'unavailable' })
  })
})

describe('messages', () => {
  it('say what to do in plain words', () => {
    expect(proofRefusalMessage('no_factor', 'to decide held fixes')).toBe('Add an authenticator app in Settings › Security to decide held fixes. Mushi Mushi asks for it so an agent using your browser cannot decide for you.')
    expect(proofRefusalMessage('not_fresh', 'to merge past the review')).toBe("Verify it's you with the 6-digit code from your authenticator app to merge past the review.")
    // Where the server offers passkeys (MUSHI_PASSKEY_MFA), the words say so.
    expect(proofRefusalMessage('not_fresh', 'to merge past the review', true)).toBe("Verify it's you with your passkey or authenticator app to merge past the review.")
    expect(proofRefusalMessage('no_factor', 'to decide held fixes', true)).toContain('Add a passkey or an authenticator app in Settings › Security')
    expect(proofRefusalMessage('factor_new')).toContain('Your authenticator app is new.')
    // An AI agent's own account: a plain refusal no check changes.
    expect(proofRefusalMessage('agent_account', 'to decide held fixes')).toBe("A person decides held fixes; this account is an agent's.")
    expect(proofRefusalMessage('agent_account', 'to queue these fixes')).toBe("A person decides this; this account is an agent's.")
    expect(proofRefusalMessage('factor_new')).toContain('24 hours')
    expect(proofRefusalMessage('proof_used')).toContain('Verify again')
  })
})

describe('countsAsPerson', () => {
  it('counts a verified console decision and a GitHub account; never an unverified or pre-proof console one', () => {
    expect(countsAsPerson('person', 'person_verified')).toBe(true)
    expect(countsAsPerson('person', 'github_login')).toBe(true)
    expect(countsAsPerson('person', 'console_session')).toBe(false)
    expect(countsAsPerson('person', 'console_unverified')).toBe(false)
    expect(countsAsPerson('external', 'console_unverified')).toBe(false)
    expect(countsAsPerson('fold_agent', 'fold_listing')).toBe(false)
    expect(isUnverifiedConsole('console_session')).toBe(true)
    expect(isUnverifiedConsole('console_unverified')).toBe(true)
    expect(isUnverifiedConsole('person_verified')).toBe(false)
  })
})

describe('wantsProof and proofItems', () => {
  it('asks only on an explicit true, and keeps at most 50 distinct ids', () => {
    expect(wantsProof({ personProof: true })).toBe(true)
    expect(wantsProof({ personProof: 'true' })).toBe(false)
    expect(wantsProof(null)).toBe(false)
    expect(proofItems(['a', 'a', null, '', 'b'])).toEqual(['a', 'b'])
    expect(proofItems(Array.from({ length: 80 }, (_, i) => `id-${i}`))).toHaveLength(PROOF_ITEMS_MAX)
  })
})

describe('holdState (the one hold-clear predicate)', () => {
  const d = (evidence: string) => ({ outcome: 'fine' as const, evidence, headSha: 'h1', decidedAt: '2026-12-10T00:00:00Z' })
  it('clears a hold only with a verified person on the head', () => {
    expect(holdState(d('person_verified'), 'h1')).toBe('cleared')
    expect(holdState(d('console_session'), 'h1')).toBeNull()
    expect(holdState(d('console_unverified'), 'h1')).toBeNull()
    expect(holdState(d('person_verified'), 'h2')).toBeNull()
  })
})

describe('claimPersonProof', () => {
  type Call = { fn: string; args: Record<string, unknown> }
  const ctx = (vars: Record<string, unknown>) => ({ get: (k: string) => vars[k] }) as never
  const fakeDb = (answers: Record<string, unknown>) => {
    const calls: Call[] = []
    return {
      calls,
      db: { rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data: answers[fn] ?? null, error: null } } },
    }
  }
  const fresh = { authMethod: 'jwt', userId: 'u1', authSessionId: 's1', authAmr: [{ method: 'mfa/webauthn', timestamp: sec(20_000) }] }

  it('claims the fresh verification with the session, method, time and items', async () => {
    const { db, calls } = fakeDb({ claim_person_proof: { ok: true, proof_id: 'p1' } })
    expect(await claimPersonProof(ctx(fresh), db, { purpose: 'hold_fine', items: ['a1', 'a1'], now: NOW })).toEqual({ ok: true, proofId: 'p1', method: 'mfa/webauthn' })
    expect(calls).toEqual([{ fn: 'claim_person_proof', args: { p_user: 'u1', p_session: 's1', p_method: 'mfa/webauthn', p_amr_at: new Date(sec(20_000) * 1000).toISOString(), p_purpose: 'hold_fine', p_items: ['a1'] } }])
  })

  it('is not_console for an API key and for a request with no user', async () => {
    const { db, calls } = fakeDb({})
    expect(await claimPersonProof(ctx({ ...fresh, authMethod: 'apiKey' }), db, { purpose: 'x', items: [], now: NOW })).toEqual({ ok: false, code: 'not_console' })
    expect(await claimPersonProof(ctx({ ...fresh, userId: undefined }), db, { purpose: 'x', items: [], now: NOW })).toEqual({ ok: false, code: 'not_console' })
    expect(calls).toEqual([])
  })

  it('without a fresh verification: no_factor for someone with none, not_fresh otherwise; nothing claimed', async () => {
    const stale = { ...fresh, authAmr: [{ method: 'mfa/webauthn', timestamp: sec(10 * 60_000) }] }
    const none = fakeDb({ person_factors: [] })
    expect(await claimPersonProof(ctx(stale), none.db, { purpose: 'x', items: [], now: NOW })).toEqual({ ok: false, code: 'no_factor' })
    const some = fakeDb({ person_factors: [{ id: 'f1', type: 'webauthn', created_at: 't', counts: true }] })
    expect(await claimPersonProof(ctx(stale), some.db, { purpose: 'x', items: [], now: NOW })).toEqual({ ok: false, code: 'not_fresh' })
    // An in-process sub-request carries no amr and no session: never a proof.
    expect(await claimPersonProof(ctx({ authMethod: 'jwt', userId: 'u1' }), some.db, { purpose: 'x', items: [], now: NOW })).toEqual({ ok: false, code: 'not_fresh' })
    expect([...none.calls, ...some.calls].map((c) => c.fn)).not.toContain('claim_person_proof')
  })

  it('passes the database refusal through, and a failed call is unavailable', async () => {
    const used = fakeDb({ claim_person_proof: { ok: false, code: 'proof_used' } })
    expect(await claimPersonProof(ctx(fresh), used.db, { purpose: 'x', items: [], now: NOW })).toEqual({ ok: false, code: 'proof_used' })
    const broken = { rpc: async () => ({ data: null, error: { message: 'boom' } }) }
    expect(await claimPersonProof(ctx(fresh), broken, { purpose: 'x', items: [], now: NOW })).toEqual({ ok: false, code: 'unavailable' })
  })
})

describe('alertNewFactors', () => {
  const factor = { id: 'f1', type: 'webauthn' as const, name: 'Key', createdAt: 't', alertedAt: null, confirmedAt: null, counts: false }
  const fake = () => {
    const calls: string[] = []
    return { calls, db: { rpc: async (fn: string) => { calls.push(fn); return { data: true, error: null } } } }
  }
  it('starts the 24 h clock only after the email went out', async () => {
    const { db, calls } = fake()
    const sent: string[] = []
    const n = await alertNewFactors(db, 'u1', 'me@example.test', { email: async (_to, subject, text) => { sent.push(`${subject}\n${text}`) }, confirmUrl: (t) => `https://console.test/settings?tab=security&confirm-factor=${t}` }, [factor])
    expect(n).toBe(1)
    expect(calls).toEqual(['note_person_factor_alert', 'mark_person_factor_alerted'])
    expect(sent[0]).toContain('A new passkey was added to Mushi Mushi')
    expect(sent[0]).toMatch(/confirm-factor=[0-9a-f]{64}/)
  })
  it('a failed email never starts the clock (the next read tries again)', async () => {
    const { db, calls } = fake()
    const n = await alertNewFactors(db, 'u1', 'me@example.test', { email: async () => { throw new Error('no sender') }, confirmUrl: () => 'x' }, [factor])
    expect(n).toBe(0)
    expect(calls).toEqual(['note_person_factor_alert'])
  })
  it('skips factors already alerted or confirmed, and a person with no email', async () => {
    const { db, calls } = fake()
    const deps = { email: async () => {}, confirmUrl: () => 'x' }
    expect(await alertNewFactors(db, 'u1', 'me@example.test', deps, [{ ...factor, alertedAt: 't' }, { ...factor, id: 'f2', confirmedAt: 't' }])).toBe(0)
    expect(await alertNewFactors(db, 'u1', null, deps, [factor])).toBe(0)
    expect(calls).toEqual([])
  })
})

describe('agent accounts (owner, 2026-12-10)', () => {
  const AGENT = '9000000a-0000-4000-8000-000000000001'
  it('an AI agent\'s own account never claims a proof, even with a fresh authenticator code', async () => {
    const prev = process.env.MUSHI_AGENT_USER_IDS
    process.env.MUSHI_AGENT_USER_IDS = ` ${AGENT.toUpperCase()} , not-a-uuid`
    try {
      const calls: string[] = []
      const db = { rpc: async (fn: string) => { calls.push(fn); return { data: { ok: true, proof_id: 'p' }, error: null } } }
      const c = { get: (k: string) => ({ authMethod: 'jwt', userId: AGENT, authSessionId: 's1', authAmr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] } as Record<string, unknown>)[k] } as never
      expect(await claimPersonProof(c, db, { purpose: 'hold_fine', items: ['a'] })).toEqual({ ok: false, code: 'agent_account' })
      expect(calls).toEqual([])
    } finally {
      if (prev === undefined) delete process.env.MUSHI_AGENT_USER_IDS
      else process.env.MUSHI_AGENT_USER_IDS = prev
    }
  })
})
