/**
 * FILE: packages/server/src/__tests__/verify-host-jwt.test.ts
 * PURPOSE: The key list of a customer's sign-in provider is read through the safe public fetch, and a
 *          token must say when it ends (verify-host-jwt.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

let jwksUrl = ''
const stored: unknown[] = []
const fakeDb = {
  from: (table: string) => {
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'update']) chain[m] = () => chain
    chain.limit = async () => ({ data: [{ provider: 'custom', jwks_url: jwksUrl, audience: null, issuer: null }], error: null })
    chain.maybeSingle = async () => ({ data: null, error: null })
    chain.upsert = async (row: unknown) => { stored.push([table, row]); return { error: null } }
    return chain
  },
}
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fakeDb }))

const { verifyHostJwt } = await import('../../supabase/functions/_shared/verify-host-jwt.ts')

const b64 = (v: string | ArrayBuffer) => Buffer.from(v as never).toString('base64url')
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', use: 'sig' }

async function token(claims: Record<string, unknown>) {
  const head = `${b64(JSON.stringify({ alg: 'ES256', kid: 'k1' }))}.${b64(JSON.stringify(claims))}`
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(head))
  return `${head}.${b64(sig)}`
}
const soon = () => Math.floor(Date.now() / 1000) + 600
const check = async (claims: Record<string, unknown>) => verifyHostJwt({ token: await token(claims), projectId: 'p1', expectedSub: 'user-1' })

let answers: Record<string, () => Response>
const asked: string[] = []
beforeEach(() => {
  stored.length = 0
  asked.length = 0
  // A new address per test: the module keeps the keys it read.
  jwksUrl = `https://login.example.com/${crypto.randomUUID()}/jwks.json`
  answers = { [jwksUrl]: () => Response.json({ keys: [jwk] }) }
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    asked.push(String(url))
    const res = answers[String(url)]?.() ?? new Response('', { status: 404 })
    // What a real fetch does when it is not told to stop at a redirect.
    const to = res.headers.get('location')
    if (to && init?.redirect !== 'manual') { asked.push(to); return answers[to]?.() ?? new Response('', { status: 404 }) }
    return res
  })
})

describe('the address of the key list', () => {
  it('is https when it is added and when it is changed', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/rewards.ts'), 'utf8')
    expect(src.match(/jwks_url: z\./g)).toBeNull()
    expect(src.match(/jwks_url: jwksUrlField\b/g)).toHaveLength(2)
  })
})

describe('verifyHostJwt', () => {
  it('accepts a signed token that has not ended', async () => {
    expect(await check({ sub: 'user-1', exp: soon() })).toMatchObject({ sub: 'user-1', provider: 'custom' })
    expect(stored).toHaveLength(1)
  })

  it.each([['missing', undefined], ['not a number', 'never'], ['in the past', 1]])('refuses a token whose end is %s', async (_what, exp) => {
    await expect(check({ sub: 'user-1', exp })).rejects.toThrow(/expir/i)
  })

  it.each(['http://login.example.com/jwks.json', 'https://169.254.169.254/jwks.json', 'https://localhost/jwks.json'])('does not ask %s', async (url) => {
    jwksUrl = url
    answers[url] = () => Response.json({ keys: [jwk] })
    await expect(check({ sub: 'user-1', exp: soon() })).rejects.toThrow()
    expect(asked).toEqual([])
  })

  it('does not follow a redirect to a private address', async () => {
    const inside = 'http://10.0.0.5/jwks.json'
    answers[jwksUrl] = () => new Response('', { status: 302, headers: { location: inside } })
    answers[inside] = () => Response.json({ keys: [jwk] })
    await expect(check({ sub: 'user-1', exp: soon() })).rejects.toThrow()
    expect(asked).toEqual([jwksUrl])
    expect(stored).toEqual([])
  })

  it('stores nothing when the answer is not a key list', async () => {
    answers[jwksUrl] = () => new Response('<html>')
    await expect(check({ sub: 'user-1', exp: soon() })).rejects.toThrow(/key list/)
    expect(stored).toEqual([])
  })
})
