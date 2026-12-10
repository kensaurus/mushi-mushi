/**
 * FILE: packages/server/src/__tests__/person-proof-routes.test.ts
 * PURPOSE: R4-2 account routes on a fake database: GET /v1/admin/me/person-proof reports the
 *          person's factors and "ask right after sign-in" (default off); PUT …/settings turns it on
 *          only with a factor, and off only with a fresh check (an agent must not switch it off).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const USER = '2000000f-0000-4000-8000-0000000000dd'
const mocks = vi.hoisted(() => ({
  factors: [] as Array<Record<string, unknown>>,
  proof: { ok: false, code: 'not_fresh' } as Record<string, unknown>,
  claims: 0,
}))
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/email.ts', () => ({ sendTransactionalEmail: vi.fn(async () => ({ ok: true, id: null })) }))
vi.mock('../../supabase/functions/_shared/person-proof-db.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  personFactors: async () => mocks.factors,
  alertNewFactors: async () => 0,
  claimPersonProof: async () => ((mocks.claims += 1), mocks.proof),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerPersonProofRoutes } = await import('../../supabase/functions/api/routes/person-proof.ts')
  app = new Hono()
  registerPersonProofRoutes(app as never)
})

const key = { id: 'f1', type: 'webauthn', name: 'Laptop', createdAt: '2026-12-01T00:00:00Z', alertedAt: '2026-12-01T00:00:00Z', confirmedAt: null, counts: true }

beforeEach(() => {
  mocks.factors = [key]
  mocks.proof = { ok: false, code: 'not_fresh' }
  mocks.claims = 0
  db = makeFakeDb({ person_security_settings: [] })
})

const put = async (body: unknown) => {
  const res = await app.request('/v1/admin/me/person-proof/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}
const get = async () => ((await (await app.request('/v1/admin/me/person-proof')).json()) as { data: Record<string, unknown> }).data

describe('ask for the passkey right after sign-in', () => {
  it('is off by default', async () => {
    expect(await get()).toMatchObject({ hasFactor: true, requireMfaAtSignIn: false })
  })

  it('turns on with a factor and no check; never without a factor', async () => {
    mocks.factors = []
    expect((await put({ requireMfaAtSignIn: true })).status).toBe(409)
    mocks.factors = [key]
    expect((await put({ requireMfaAtSignIn: true })).status).toBe(200)
    expect(mocks.claims).toBe(0)
    expect(await get()).toMatchObject({ requireMfaAtSignIn: true })
  })

  it('turns off only with a fresh check, and says why when there is none', async () => {
    db = makeFakeDb({ person_security_settings: [{ user_id: USER, require_mfa_at_sign_in: true }] })
    const refused = await put({ requireMfaAtSignIn: false })
    expect(refused.status).toBe(403)
    expect(refused.json.error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh' })
    expect(await get()).toMatchObject({ requireMfaAtSignIn: true })
    mocks.proof = { ok: true, proofId: 'p1', method: 'mfa/webauthn' }
    expect((await put({ requireMfaAtSignIn: false, personProof: true })).status).toBe(200)
    expect(await get()).toMatchObject({ requireMfaAtSignIn: false })
  })

  it('refuses a body that is not a boolean', async () => {
    expect((await put({ requireMfaAtSignIn: 'yes' })).status).toBe(400)
  })
})
