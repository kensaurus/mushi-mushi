/**
 * The docs site's migration-checklist token (ADR 0091): the docs origin
 * gets a short-lived token that only the migration-progress routes accept,
 * never the console's session token.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  DOCS_SYNC_TOKEN_TTL_SECONDS,
  docsSyncSecretFrom,
  docsSyncTokenOrJwt,
  isDocsSyncToken,
  mintDocsSyncToken,
  verifyDocsSyncToken,
} from '../../supabase/functions/_shared/docs-sync-token.ts'

const SECRET = 'test-secret-for-docs-sync'
const USER = '6f1c1c2e-1111-4222-8333-944455556666'
const NOW = 1_800_000_000

describe('docs sync token', () => {
  it('round-trips the user id within its lifetime', async () => {
    const { token, expiresAt } = await mintDocsSyncToken(SECRET, USER, NOW)
    expect(isDocsSyncToken(token)).toBe(true)
    expect(expiresAt).toBe(NOW + DOCS_SYNC_TOKEN_TTL_SECONDS)
    expect(DOCS_SYNC_TOKEN_TTL_SECONDS).toBeLessThanOrEqual(3600)
    expect(await verifyDocsSyncToken(SECRET, token, NOW + 10)).toBe(USER)
  })

  it('expires', async () => {
    const { token, expiresAt } = await mintDocsSyncToken(SECRET, USER, NOW)
    expect(await verifyDocsSyncToken(SECRET, token, expiresAt)).toBeNull()
  })

  it('rejects a token signed with another secret', async () => {
    const { token } = await mintDocsSyncToken('another-secret', USER, NOW)
    expect(await verifyDocsSyncToken(SECRET, token, NOW)).toBeNull()
  })

  it('rejects a payload changed after signing (another user, longer life)', async () => {
    const { token } = await mintDocsSyncToken(SECRET, USER, NOW)
    const [body, sig] = token.slice(4).split('.')
    const payload = JSON.parse(Buffer.from(body!, 'base64url').toString())
    for (const forged of [{ ...payload, sub: 'someone-else' }, { ...payload, exp: payload.exp + 86400 }]) {
      const forgedBody = Buffer.from(JSON.stringify(forged)).toString('base64url')
      expect(await verifyDocsSyncToken(SECRET, `mdt_${forgedBody}.${sig}`, NOW)).toBeNull()
    }
  })

  it('rejects garbage and a normal session JWT', async () => {
    for (const t of ['', 'mdt_', 'mdt_abc', 'mdt_a.b.c', 'eyJhbGciOiJIUzI1NiJ9.e30.sig']) {
      expect(await verifyDocsSyncToken(SECRET, t, NOW)).toBeNull()
    }
    expect(await verifyDocsSyncToken('', (await mintDocsSyncToken(SECRET, USER, NOW)).token, NOW)).toBeNull()
  })

  it('derives a separate secret from the service-role key unless one is set', () => {
    expect(docsSyncSecretFrom({ explicit: ' own ', serviceRoleKey: 'srk' })).toBe('own')
    const derived = docsSyncSecretFrom({ serviceRoleKey: 'srk' })
    expect(derived).not.toBe('srk')
    expect(derived.length).toBeGreaterThan(3)
    expect(docsSyncSecretFrom({})).toBe('')
  })
})

function fakeContext(authorization?: string) {
  const vars: Record<string, string> = {}
  const c = {
    req: { header: (name: string) => (name === 'Authorization' ? authorization : undefined) },
    set: (k: string, v: string) => {
      vars[k] = v
    },
    json: (body: unknown, status: number) => new Response(JSON.stringify(body), { status }),
  }
  return { c: c as never, vars }
}

describe('docsSyncTokenOrJwt middleware', () => {
  it('a valid docs token authenticates its user without the JWT check', async () => {
    const { token } = await mintDocsSyncToken(SECRET, USER)
    const fallback = vi.fn()
    const next = vi.fn(async () => {})
    const { c, vars } = fakeContext(`Bearer ${token}`)
    await docsSyncTokenOrJwt(fallback, () => SECRET)(c, next)
    expect(fallback).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledOnce()
    expect(vars).toEqual({ userId: USER, authMethod: 'docsToken' })
  })

  it('a bad docs token gets 401 and never reaches the route', async () => {
    const { token } = await mintDocsSyncToken('wrong', USER)
    const fallback = vi.fn()
    const next = vi.fn(async () => {})
    const { c } = fakeContext(`Bearer ${token}`)
    const res = (await docsSyncTokenOrJwt(fallback, () => SECRET)(c, next)) as Response
    expect(res.status).toBe(401)
    expect(next).not.toHaveBeenCalled()
    expect(fallback).not.toHaveBeenCalled()
  })

  it('anything else goes through the normal session check', async () => {
    const fallback = vi.fn(async () => {})
    const next = vi.fn(async () => {})
    const { c } = fakeContext('Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig')
    await docsSyncTokenOrJwt(fallback, () => SECRET)(c, next)
    expect(fallback).toHaveBeenCalledOnce()
  })
})
