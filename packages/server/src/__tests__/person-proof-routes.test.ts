/**
 * FILE: packages/server/src/__tests__/person-proof-routes.test.ts
 * PURPOSE: R4-2 account routes on a fake database: GET /v1/admin/me/person-proof says what this
 *          server offers (passkeys only with MUSHI_PASSKEY_MFA; hosted Supabase offers authenticator
 *          apps only) and whether the account is an AI agent's (MUSHI_AGENT_USER_IDS); an agent's
 *          account never gets a batch proof (403 AGENT_ACCOUNT, plain words).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const USER = '2000000f-0000-4000-8000-0000000000dd'
const mocks = vi.hoisted(() => ({ claims: 0 }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string) => {
      if (fn === 'person_factors') return { data: [{ id: 'f1', type: 'totp', name: 'Phone', created_at: '2026-12-01T00:00:00Z', alerted_at: '2026-12-01T00:00:00Z', confirmed_at: null, counts: true }], error: null }
      if (fn === 'claim_person_proof') { mocks.claims += 1; return { data: { ok: true, proof_id: 'p1' }, error: null } }
      return { data: null, error: null }
    },
  }),
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    c.set('authSessionId', 's1')
    c.set('authAmr', [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }])
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/email.ts', () => ({ sendTransactionalEmail: vi.fn(async () => ({ ok: true, id: null })) }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = undefined
  const { registerPersonProofRoutes } = await import('../../supabase/functions/api/routes/person-proof.ts')
  app = new Hono()
  registerPersonProofRoutes(app as never)
})
const saved = { agents: process.env.MUSHI_AGENT_USER_IDS, passkeys: process.env.MUSHI_PASSKEY_MFA }
beforeEach(() => {
  mocks.claims = 0
  delete process.env.MUSHI_AGENT_USER_IDS
  delete process.env.MUSHI_PASSKEY_MFA
})
afterEach(() => {
  if (saved.agents === undefined) delete process.env.MUSHI_AGENT_USER_IDS
  else process.env.MUSHI_AGENT_USER_IDS = saved.agents
  if (saved.passkeys === undefined) delete process.env.MUSHI_PASSKEY_MFA
  else process.env.MUSHI_PASSKEY_MFA = saved.passkeys
})

const get = async () => ((await (await app.request('/v1/admin/me/person-proof')).json()) as { data: Record<string, unknown> }).data
const batch = async () => {
  const res = await app.request('/v1/admin/me/person-proof/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ purpose: 'merge_batch', items: ['a', 'b'] }) })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

describe('GET /v1/admin/me/person-proof', () => {
  it('offers authenticator apps only unless the server says passkeys work', async () => {
    expect(await get()).toMatchObject({ hasFactor: true, passkeys: false, agent: false })
    process.env.MUSHI_PASSKEY_MFA = '1'
    expect(await get()).toMatchObject({ passkeys: true })
  })
  it('says when the account is an AI agent\'s', async () => {
    process.env.MUSHI_AGENT_USER_IDS = USER
    expect(await get()).toMatchObject({ agent: true })
  })
})

describe('POST /v1/admin/me/person-proof/batch', () => {
  it('gives a person one proof for the listed batch', async () => {
    const res = await batch()
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ proofId: 'p1', items: ['a', 'b'] })
  })
  it('never gives one to an AI agent\'s account, in plain words', async () => {
    process.env.MUSHI_AGENT_USER_IDS = USER
    const res = await batch()
    expect(res.status).toBe(403)
    expect(res.json.error).toMatchObject({ code: 'AGENT_ACCOUNT', reason: 'agent_account', message: "A person decides this; this account is an agent's." })
    expect(mocks.claims).toBe(0)
  })
})
