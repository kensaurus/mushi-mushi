/**
 * ADR 0093: a person with a verified second factor, or a member of a team that
 * requires one (user_requires_mfa, second-step-rule.runtime.test.ts). jwtAuth
 * refuses their one-step (aal1) console session with 403 MFA_REQUIRED,
 * lets an aal2 session through, leaves everyone else alone, and refuses
 * (503) when it cannot read the rule rather than letting the session in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = vi.fn()
  logger.child = () => logger
  return logger
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const db = vi.hoisted(() => ({
  auth: null as unknown,
  rpc: vi.fn(),
}))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))

import { jwtAuth } from '../../supabase/functions/_shared/auth.ts'
import { forgetMfaRequirement } from '../../supabase/functions/_shared/mfa-policy.ts'

const USER = '11111111-1111-4111-8111-111111111111'

function claims(aal?: string) {
  return { sub: USER, email: 'dev@example.test', role: 'authenticated', ...(aal ? { aal } : {}) }
}

function ctx() {
  const vars = new Map<string, unknown>()
  let response: { body: any; status: number } | null = null
  const c = {
    req: { header: (k: string) => (k.toLowerCase() === 'authorization' ? 'Bearer token' : undefined), raw: new Request('https://x.test') },
    set: (k: string, v: unknown) => vars.set(k, v),
    get: (k: string) => vars.get(k),
    json: (body: unknown, status = 200) => {
      response = { body, status }
      return response
    },
  }
  return { c, vars, response: () => response }
}

async function run(aal: string | undefined) {
  db.auth = { getClaims: vi.fn(async () => ({ data: { claims: claims(aal) }, error: null })) }
  const { c, vars, response } = ctx()
  const next = vi.fn(async () => {})
  await jwtAuth(c as never, next)
  return { next, vars, response: response() }
}

beforeEach(() => {
  forgetMfaRequirement()
  db.rpc.mockReset()
})

describe('a session that needs the second step', () => {
  it('refuses a one-step session of a member with MFA_REQUIRED and a plain sentence', async () => {
    db.rpc.mockResolvedValue({ data: true, error: null })
    const { next, response } = await run('aal1')
    expect(next).not.toHaveBeenCalled()
    expect(response?.status).toBe(403)
    expect(response?.body.error.code).toBe('MFA_REQUIRED')
    expect(response?.body.error.message).toMatch(/two-step sign-in/)
    expect(db.rpc).toHaveBeenCalledWith('user_requires_mfa', { p_user_id: USER })
  })

  it('refuses a token with no aal claim the same way', async () => {
    db.rpc.mockResolvedValue({ data: true, error: null })
    const { next, response } = await run(undefined)
    expect(next).not.toHaveBeenCalled()
    expect(response?.status).toBe(403)
  })

  it('lets a two-step session through without asking the database', async () => {
    db.rpc.mockResolvedValue({ data: true, error: null })
    const { next, vars } = await run('aal2')
    expect(next).toHaveBeenCalledTimes(1)
    expect(vars.get('authAal')).toBe('aal2')
    expect(db.rpc).not.toHaveBeenCalled()
  })

  it('lets a one-step session through when no team of the user requires it', async () => {
    db.rpc.mockResolvedValue({ data: false, error: null })
    const { next, vars } = await run('aal1')
    expect(next).toHaveBeenCalledTimes(1)
    expect(vars.get('authAal')).toBe('aal1')
  })

  it('refuses with 503 when the rule cannot be read, instead of letting the session in', async () => {
    db.rpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'boom' } })
    const { next, response } = await run('aal1')
    expect(next).not.toHaveBeenCalled()
    expect(response?.status).toBe(503)
    expect(response?.body.error.code).toBe('MFA_CHECK_UNAVAILABLE')
  })

  it('refuses with 503 when the rule is missing or gives no answer: not knowing is not "not needed"', async () => {
    for (const answer of [
      { data: null, error: { code: 'PGRST202', message: 'not found' } },
      { data: null, error: { code: '42883', message: 'no function' } },
      { data: null, error: null },
    ]) {
      db.rpc.mockResolvedValue(answer)
      const { next, response } = await run('aal1')
      expect(next).not.toHaveBeenCalled()
      expect(response?.status).toBe(503)
    }
  })

  it('never keeps a failed answer: the next call asks again', async () => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'boom' } }).mockResolvedValueOnce({ data: false, error: null })
    expect((await run('aal1')).response?.status).toBe(503)
    expect((await run('aal1')).next).toHaveBeenCalledTimes(1)
  })

  it('keeps an answer per user for a minute, so a burst of calls costs one read', async () => {
    db.rpc.mockResolvedValue({ data: true, error: null })
    await run('aal1')
    await run('aal1')
    await run('aal1')
    expect(db.rpc).toHaveBeenCalledTimes(1)
  })
})
