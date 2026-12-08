/**
 * FILE: edge-proxy.test.ts
 * PURPOSE: `api` forwards CI runner, inventory and Ask Mushi paths to
 *          `api-ext` (deploy size limit, 2026-10-21), and `/openapi.json` to
 *          `api-loop`. The forward must keep the caller's auth headers,
 *          method, query and body, drop hop-by-hop headers, and hand back a
 *          response whose headers `api`'s CORS middleware can still set.
 */

import { describe, expect, it } from 'vitest'
import {
  CLIENT_IP_HEADER,
  CLIENT_IP_SIG_HEADER,
  forwardedClientIp,
  proxyTargetUrl,
  proxyToFunction,
  verifiedClientIp,
} from '../../supabase/functions/_shared/edge-proxy.ts'

const SUPABASE = 'https://ref.supabase.co'

describe('proxyTargetUrl', () => {
  it('maps an api path onto the other function, keeping the query', () => {
    expect(proxyTargetUrl(`${SUPABASE}/`, 'api-ext', '/v1/admin/ci/overview', '?refresh=1')).toBe(
      `${SUPABASE}/functions/v1/api-ext/v1/admin/ci/overview?refresh=1`,
    )
  })

  it('refuses anything but a /v1/ path and a plain function name', () => {
    expect(() => proxyTargetUrl(SUPABASE, 'api-ext', '/../admin', '')).toThrow(/only \/v1\//)
    expect(() => proxyTargetUrl(SUPABASE, 'api-ext', '/openapi.json/../v1/admin', '')).toThrow(/only \/v1\//)
    expect(() => proxyTargetUrl(SUPABASE, '../api', '/v1/x', '')).toThrow(/bad function name/)
  })

  // The public spec lives at /functions/v1/api/openapi.json (agent card). It
  // moved to api-loop with the 2026-12-02 size split, so the forward path is
  // /openapi.json, outside the /v1/ prefix every other forward uses.
  it('forwards /openapi.json to api-loop', () => {
    expect(proxyTargetUrl(SUPABASE, 'api-loop', '/openapi.json', '')).toBe(
      `${SUPABASE}/functions/v1/api-loop/openapi.json`,
    )
    expect(proxyTargetUrl(`${SUPABASE}/`, 'api-loop', '/openapi.json', '?x=1')).toBe(
      `${SUPABASE}/functions/v1/api-loop/openapi.json?x=1`,
    )
  })
})

describe('proxyToFunction', () => {
  it('forwards method, auth headers and body, and returns mutable headers', async () => {
    const seen: { url?: string; init?: RequestInit } = {}
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.url = url
      seen.init = init
      return new Response('{"ok":true}', { status: 201, headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' } })
    }) as unknown as typeof fetch
    const req = new Request('https://ref.supabase.co/functions/v1/api/v1/ingest/runner?x=1', {
      method: 'POST',
      headers: { 'X-Mushi-Api-Key': 'mushi_test', Authorization: 'Bearer jwt', Host: 'ref.supabase.co', 'Content-Type': 'application/json' },
      body: '{"kind":"job"}',
    })
    const res = await proxyToFunction(req, 'api-ext', '/v1/ingest/runner', { supabaseUrl: SUPABASE, fetchImpl })

    expect(seen.url).toBe(`${SUPABASE}/functions/v1/api-ext/v1/ingest/runner?x=1`)
    expect(seen.init?.method).toBe('POST')
    const sent = seen.init?.headers as Headers
    expect(sent.get('x-mushi-api-key')).toBe('mushi_test')
    expect(sent.get('authorization')).toBe('Bearer jwt')
    expect(sent.get('host')).toBeNull()
    expect(sent.get('x-mushi-forwarded-by')).toBe('api')
    expect(await new Response(seen.init?.body as BodyInit).text()).toBe('{"kind":"job"}')

    expect(res.status).toBe(201)
    expect(res.headers.get('transfer-encoding')).toBeNull()
    res.headers.set('access-control-allow-origin', 'https://kensaur.us')
    expect(res.headers.get('access-control-allow-origin')).toBe('https://kensaur.us')
    expect(await res.json()).toEqual({ ok: true })
  })

  it('drops a client-supplied IP header and signs the real IP when given a secret', async () => {
    let sent: Headers | undefined
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent = init.headers as Headers
      return new Response('{}')
    }) as unknown as typeof fetch
    const req = new Request(`${SUPABASE}/functions/v1/api/v1/public/production-check`, {
      method: 'POST',
      headers: { 'cf-connecting-ip': '198.51.100.4', [CLIENT_IP_HEADER]: '10.0.0.1', [CLIENT_IP_SIG_HEADER]: 'forged' },
      body: '{}',
    })
    await proxyToFunction(req, 'api-ext', '/v1/public/production-check', { supabaseUrl: SUPABASE, fetchImpl, clientIpSecret: 'secret' })
    expect(sent?.get(CLIENT_IP_HEADER)).toBe('198.51.100.4')
    const header = (n: string) => sent?.get(n)
    expect(await verifiedClientIp(header, 'secret')).toBe('198.51.100.4')
    expect(await verifiedClientIp(header, 'other-secret')).toBeNull()

    const again = new Request(`${SUPABASE}/functions/v1/api/v1/public/scoreboard`, {
      headers: { 'cf-connecting-ip': '198.51.100.4', [CLIENT_IP_HEADER]: '10.0.0.1', [CLIENT_IP_SIG_HEADER]: 'forged' },
    })
    await proxyToFunction(again, 'api-ext', '/v1/public/scoreboard', { supabaseUrl: SUPABASE, fetchImpl })
    expect(sent?.get(CLIENT_IP_HEADER)).toBeNull()
    expect(sent?.get(CLIENT_IP_SIG_HEADER)).toBeNull()
  })

  // 2026-12-01: the public diagram moved to api-loop; its per-IP limit must not see api's address.
  it('forwardedClientIp: a signed x-mushi-client-ip wins over cf-connecting-ip; a forged one does not', async () => {
    let sent: Headers | undefined
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent = init.headers as Headers
      return new Response('{}')
    }) as unknown as typeof fetch
    const req = new Request(`${SUPABASE}/functions/v1/api/v1/public/diagrams/o/r`, { headers: { 'cf-connecting-ip': '198.51.100.7' } })
    await proxyToFunction(req, 'api-loop', '/v1/public/diagrams/o/r', { supabaseUrl: SUPABASE, fetchImpl, clientIpSecret: 'secret' })
    // In api-loop the hop's own Cloudflare header is api's address.
    const atLoop = (n: string) => (n === 'cf-connecting-ip' ? '34.1.1.1' : sent?.get(n))
    expect(await forwardedClientIp(atLoop, 'secret')).toBe('198.51.100.7')
    const forgedHeaders: Record<string, string> = { 'cf-connecting-ip': '5.5.5.5', [CLIENT_IP_HEADER]: '9.9.9.9', [CLIENT_IP_SIG_HEADER]: 'a'.repeat(64) }
    expect(await forwardedClientIp((n) => forgedHeaders[n], 'secret')).toBe('5.5.5.5')
    expect(await forwardedClientIp(() => undefined, 'secret')).toBeNull()
  })

  it('the public diagram route reads the forwarded IP for its limit and visitor hash', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/repo-diagram.ts'), 'utf8')
    const route = src.slice(src.indexOf("app.get('/v1/public/diagrams/:owner/:repo'"))
    expect(route).toContain("await forwardedClientIp((n) => c.req.header(n), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))")
    expect(route.indexOf('forwardedClientIp(')).toBeLessThan(route.indexOf("claimIpRateLimit(db, ip, 'public-diagram'"))
  })

  it('sends no body for GET', async () => {
    let body: unknown = 'unset'
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      body = init.body
      return new Response('[]')
    }) as unknown as typeof fetch
    await proxyToFunction(new Request(`${SUPABASE}/functions/v1/api/v1/admin/inventory/stats`), 'api-ext', '/v1/admin/inventory/stats', { supabaseUrl: SUPABASE, fetchImpl })
    expect(body).toBeUndefined()
  })

  // Production 2026-12-07 18:47:38Z: api's fetch to api-ext threw "connection error: connection reset"
  // (Sentry, mushi-mushi-server), nothing caught it, and GET /v1/admin/inventory/<id> answered a bare 500.
  const reset = () => new TypeError('error sending request: client error (SendRequest): connection error: connection reset')

  it('a GET whose connection resets is tried once more, and the second answer is returned', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      if (calls === 1) throw reset()
      return new Response('{"ok":true}', { status: 200 })
    }) as unknown as typeof fetch
    const res = await proxyToFunction(new Request(`${SUPABASE}/functions/v1/api/v1/admin/inventory/x`), 'api-ext', '/v1/admin/inventory/x', { supabaseUrl: SUPABASE, fetchImpl })
    expect(calls).toBe(2)
    expect(res.status).toBe(200)
  })

  it('a second failure, or any failed write, answers 502 UPSTREAM_UNAVAILABLE instead of throwing', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      throw reset()
    }) as unknown as typeof fetch
    const get = await proxyToFunction(new Request(`${SUPABASE}/functions/v1/api/v1/admin/inventory/x`), 'api-ext', '/v1/admin/inventory/x', { supabaseUrl: SUPABASE, fetchImpl })
    expect(calls).toBe(2)
    expect(get.status).toBe(502)
    expect(await get.json()).toMatchObject({ ok: false, error: { code: 'UPSTREAM_UNAVAILABLE' } })
    // A write is never sent twice: its body is a one-time stream, and it may not be idempotent.
    calls = 0
    const post = await proxyToFunction(new Request(`${SUPABASE}/functions/v1/api/v1/admin/inventory/x`, { method: 'POST', body: '{}' }), 'api-ext', '/v1/admin/inventory/x', { supabaseUrl: SUPABASE, fetchImpl })
    expect(calls).toBe(1)
    expect(post.status).toBe(502)
  })

  it('an HTTP error from the other function is passed on, never retried', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      return new Response('{"ok":false}', { status: 500 })
    }) as unknown as typeof fetch
    const res = await proxyToFunction(new Request(`${SUPABASE}/functions/v1/api/v1/admin/inventory/x`), 'api-ext', '/v1/admin/inventory/x', { supabaseUrl: SUPABASE, fetchImpl })
    expect(calls).toBe(1)
    expect(res.status).toBe(500)
  })
})
