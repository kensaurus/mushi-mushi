/**
 * A route that names no limit of its own has the default one of its function
 * (defaultBodyLimit in body-limit.ts). It reads nothing itself: a caller without a key
 * costs nothing, a forwarded body goes on as it came, and a route's own limit wins.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { beforeEach, describe, expect, it } from 'vitest'
import { BODY_LIMITS, defaultBodyLimit, limitBody } from '../../supabase/functions/_shared/body-limit.ts'
import { proxyToFunction } from '../../supabase/functions/_shared/edge-proxy.ts'
import { decodeBody, ENCODED_BODY_FIELD, ENCODED_BODY_TYPE } from '../../supabase/functions/_shared/encoded-body.ts'
import { readBodyCapped } from '../../supabase/functions/_shared/read-body-capped.ts'

const MB = 1024 * 1024
const LIMIT = BODY_LIMITS.other
const TOO_LARGE = { ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'This request is too large. At most 2 MB can be sent here.' } }

/** A JSON body of `total` bytes in pieces; `sent.bytes` says how much was read of it. */
function json(total: number, sent = { bytes: 0 }): ReadableStream<Uint8Array> {
  const all = new Uint8Array(total).fill(97)
  all.set(new TextEncoder().encode('{"a":"'))
  all.set(new TextEncoder().encode('"}'), total - 2)
  return new ReadableStream(
    {
      pull(ctl) {
        if (sent.bytes >= total) return ctl.close()
        const piece = all.slice(sent.bytes, sent.bytes + 64 * 1024)
        sent.bytes += piece.length
        ctl.enqueue(piece)
      },
    },
    { highWaterMark: 0 },
  )
}

/** The same body sent encoded (ADR 0155): a third longer on the wire. */
async function encoded(total: number): Promise<string> {
  const plain = Buffer.from(await new Response(json(total)).arrayBuffer())
  return `{"${ENCODED_BODY_FIELD}":"${plain.toString('base64')}"}`
}
const ENCODED = { 'content-type': ENCODED_BODY_TYPE }

const did: string[] = []
const forwarded: { init?: RequestInit } = {}
const app = new Hono()
app.use('*', cors({ origin: 'https://console.test' }))
app.use('*', decodeBody())
app.use('*', defaultBodyLimit())
app.use('/key/*', async (c, next) => (c.req.header('x-key') ? next() : c.json({ ok: false }, 401)))
app.post('/key/plain', async (c) => c.json({ length: ((await c.req.json()) as { a: string }).a.length }))
app.post('/key/goes-on', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  did.push('saved')
  return c.json({ body })
})
app.post('/key/clone', async (c) => {
  const first = (await c.req.raw.clone().json()) as { a: string }
  return c.json({ first: first.a.length, second: ((await c.req.json()) as { a: string }).a.length })
})
app.post('/key/unread', (c) => c.json({ ok: true }))
app.post('/key/own', limitBody('ci'), async (c) => c.json({ length: (await c.req.text()).length }))
app.post('/key/capped', async (c) => c.json({ length: (await readBodyCapped(c.req.raw, 5 * MB))?.length ?? null }))
app.post('/key/forward', (c) =>
  proxyToFunction(c.req.raw, 'api-loop', '/v1/x', {
    supabaseUrl: 'https://db.test',
    fetchImpl: (async (_url: string, init: RequestInit) => {
      forwarded.init = init
      return new Response(String((await new Response(init.body).arrayBuffer()).byteLength))
    }) as unknown as typeof fetch,
  }),
)

const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
  app.fetch(new Request(`https://api.test${path}`, { method: 'POST', headers: { 'x-key': 'fake', origin: 'https://console.test', ...headers }, body, duplex: 'half' } as RequestInit))

beforeEach(() => {
  did.length = 0
  delete forwarded.init
})

describe('defaultBodyLimit', () => {
  it('a body up to the limit reaches the route, with and without a length', async () => {
    expect(await (await post('/key/plain', json(LIMIT))).json()).toEqual({ length: LIMIT - 8 })
    expect(await (await post('/key/plain', json(LIMIT), { 'content-length': String(LIMIT) })).json()).toEqual({ length: LIMIT - 8 })
  })

  it('over it the answer is 413, a browser may read it, and the body is read away', async () => {
    const sent = { bytes: 0 }
    const res = await post('/key/plain', json(20 * MB, sent))
    expect(res.status).toBe(413)
    expect(res.headers.get('access-control-allow-origin')).toBe('https://console.test')
    expect(await res.json()).toEqual(TOO_LARGE)
    expect(sent.bytes).toBe(20 * MB)
  })

  it('a declared length over it is refused, and the body is read away', async () => {
    const sent = { bytes: 0 }
    const res = await post('/key/plain', json(3 * MB, sent), { 'content-length': String(3 * MB) })
    expect([res.status, sent.bytes]).toEqual([413, 3 * MB])
  })

  it('a route that would go on with an empty body does nothing', async () => {
    const res = await post('/key/goes-on', json(3 * MB))
    await new Promise((r) => setTimeout(r, 20))
    expect([res.status, did]).toEqual([413, []])
  })

  it('a sender without an end gets the 413 after 32 MB', async () => {
    const stuck = new ReadableStream<Uint8Array>({ pull: (ctl) => ctl.enqueue(new Uint8Array(MB)), cancel: () => new Promise(() => {}) }, { highWaterMark: 0 })
    expect((await post('/key/plain', stuck)).status).toBe(413)
  })

  it('nothing is read for a caller without a key, nor for a route that reads no body', async () => {
    const sent = { bytes: 0 }
    const noKey = await app.fetch(new Request('https://api.test/key/plain', { method: 'POST', body: json(3 * MB, sent), duplex: 'half' } as RequestInit))
    expect([noKey.status, sent.bytes]).toEqual([401, 0])
    expect([(await post('/key/unread', json(3 * MB, sent))).status, sent.bytes]).toEqual([200, 0])
  })

  it("a route's own limit wins", async () => {
    expect(await (await post('/key/own', json(3 * MB))).json()).toEqual({ length: 3 * MB })
    expect(await (await post('/key/own', json(3 * MB), { 'content-length': String(3 * MB) })).json()).toEqual({ length: 3 * MB })
    expect(await (await post('/key/capped', json(3 * MB))).json()).toEqual({ length: 3 * MB })
    expect(await (await post('/key/capped', json(6 * MB))).json()).toEqual({ length: null })
  })

  it('a copy of the request can be read beside it', async () => {
    expect(await (await post('/key/clone', json(MB))).json()).toEqual({ first: MB - 8, second: MB - 8 })
    expect((await post('/key/clone', json(3 * MB))).status).toBe(413)
  })

  it('a forwarded body goes on as it came: the function that answers has the limit', async () => {
    const body = json(3 * MB)
    const res = await post('/key/forward', body)
    expect([res.status, await res.text()]).toEqual([200, String(3 * MB)])
  })
})

describe('a body that came encoded', () => {
  it('has the default limit on its plain text, not on what was sent', async () => {
    const full = await encoded(LIMIT)
    expect(full.length).toBeGreaterThan(LIMIT)
    expect(await (await post('/key/plain', full, ENCODED)).json()).toEqual({ length: LIMIT - 8 })
    const res = await post('/key/goes-on', await encoded(LIMIT + 1), ENCODED)
    expect([res.status, await res.json(), did]).toEqual([413, TOO_LARGE, []])
  })

  it('passes over it on a route with a larger limit of its own', async () => {
    for (const path of ['/key/own', '/key/capped']) expect(await (await post(path, await encoded(3 * MB), ENCODED)).json()).toEqual({ length: 3 * MB })
  })

  it('is forwarded as it came, still encoded', async () => {
    const body = await encoded(3 * MB)
    const res = await post('/key/forward', body, ENCODED)
    expect([res.status, await res.text()]).toEqual([200, String(body.length)])
    expect(new Headers(forwarded.init?.headers).get('content-type')).toBe(ENCODED_BODY_TYPE)
  })

  it('that cannot be decoded is a 400, and the route does nothing', async () => {
    const res = await post('/key/goes-on', `{"${ENCODED_BODY_FIELD}":"****"}`, ENCODED)
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code, did]).toEqual([400, 'BAD_ENCODED_BODY', []])
  })
})

describe('the entrances', () => {
  const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
  it.each(['api', 'api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work'])('%s has the default limit before its first route', (fn) => {
    const src = readFileSync(resolve(FUNCTIONS, fn, 'index.ts'), 'utf8')
    const at = src.search(/^app\.use\('\*', defaultBodyLimit\(\)\)/m)
    expect(at).toBeGreaterThan(-1)
    // Directly after decodeBody, so an encoded body is counted as plain text.
    expect(src.slice(0, at).trimEnd().split('\n').at(-1)).toMatch(/decodeBody\(\)/)
    // After every cors(), so a browser can read the 413.
    expect(at).toBeGreaterThan(src.lastIndexOf('cors({'))
    // Before the first route: Hono runs what is registered in order.
    const first = Math.min(...[/^register\w+\(app\b/m, /^forwardTo\w+\(\[/m, /^app\.(?:all|on|get|post)\(/m].map((re) => src.search(re)).filter((i) => i > -1))
    expect(at).toBeLessThan(first)
  })
})
