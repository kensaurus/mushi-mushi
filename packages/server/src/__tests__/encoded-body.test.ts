/**
 * FILE: encoded-body.test.ts
 * PURPOSE: The API reads a JSON body sent as base64 in one field (ADR 0155).
 *          Nothing is read before a route reads: no key, no byte. A route then
 *          sees the request it would have seen with the plain body, with the
 *          limits of body-limit.ts, and a body that cannot be read has one
 *          answer. A forwarded body goes on as it came.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { describe, expect, it, vi } from 'vitest'
import { BODY_LIMITS, bodyTooLargeError, limitBody } from '../../supabase/functions/_shared/body-limit.ts'
import { decodeBody, ENCODED_BODY_FIELD, ENCODED_BODY_TYPE, postToFunction, unpackOnRead } from '../../supabase/functions/_shared/encoded-body.ts'
import { proxyToFunction } from '../../supabase/functions/_shared/edge-proxy.ts'
import * as sdk from '../../../core/src/encoded-body.ts'
import { reportSubmissionSchema } from '../../supabase/functions/_shared/schemas.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const URL_ = 'https://ref.supabase.co/functions/v1/api/v1/reports'
const TEXTS = [`node -e "require('fs').writeFileSync('a.txt','b')"`, 'TypeError: x is not a function\n    at run (app.js:1:2)', '保存すると画面が白くなる 😀']
const MB = 1024 * 1024

const wrap = (json: string) => JSON.stringify({ [ENCODED_BODY_FIELD]: Buffer.from(json).toString('base64') })
/** A body that arrives in pieces of `size` bytes and only when asked for; `sent` counts them. */
function pieces(text: string, size = 65_521, sent = { bytes: 0 }): ReadableStream<Uint8Array> {
  const wire = new TextEncoder().encode(text)
  return new ReadableStream(
    {
      pull(ctl) {
        if (sent.bytes >= wire.length) return ctl.close()
        const piece = wire.slice(sent.bytes, sent.bytes + size)
        sent.bytes += piece.length
        ctl.enqueue(piece)
      },
    },
    { highWaterMark: 0 },
  )
}
const encoded = (body: string | ReadableStream, headers: Record<string, string> = {}) =>
  new Request(URL_, { method: 'POST', headers: { 'content-type': ENCODED_BODY_TYPE, 'x-key': 'mushi_test', ...headers }, body, duplex: 'half' } as RequestInit)
const error = async (res: Response) => ({ status: res.status, ...((await res.json()) as { error?: { code: string; message: string } }).error })

/** What a route writes that goes on with {} when it cannot read the body. */
const wrote = vi.fn()
const onError = vi.fn((_err: Error, c: Context) => c.json({ ok: false, error: { code: 'INTERNAL', message: 'x' } }, 500))
function app() {
  const a = new Hono()
  a.onError(onError)
  a.use('*', cors({ origin: 'https://app.test' }))
  a.use('*', decodeBody() as never)
  const key = async (c: Context, next: () => Promise<void>) => (c.req.header('x-key') === 'mushi_test' ? next() : c.json({ ok: false, error: { code: 'INVALID_API_KEY', message: 'x' } }, 401))
  a.post('/functions/v1/api/v1/reports', key, async (c) => c.json({ text: await c.req.text(), type: c.req.header('content-type'), length: c.req.header('content-length') ?? null, key: c.req.header('x-key') }))
  a.post('/json', key, async (c) => c.json({ got: await c.req.json() }))
  a.post('/swallows', key, async (c) => {
    const got = await c.req.json().catch(() => ({}))
    wrote()
    return c.json({ got })
  })
  a.post('/limited', key, limitBody('sdk') as never, async (c) => c.json({ got: ((await c.req.json()) as { t: string }).t.length }))
  return a
}
const at = (path: string, body: string | ReadableStream, headers: Record<string, string> = {}) =>
  app().request(new Request(`https://x.test${path}`, { method: 'POST', headers: { 'content-type': ENCODED_BODY_TYPE, 'x-key': 'mushi_test', ...headers }, body, duplex: 'half' } as RequestInit))

describe('a route behind decodeBody', () => {
  it.each(TEXTS)('reads what the SDKs send, with the same field and type: %s', async (description) => {
    const json = JSON.stringify({ description })
    expect([sdk.ENCODED_BODY_FIELD, sdk.ENCODED_BODY_TYPE]).toEqual([ENCODED_BODY_FIELD, ENCODED_BODY_TYPE])
    expect(await (await at('/json', sdk.encodeBody(json))).json()).toEqual({ got: { description } })
  })

  it.each(TEXTS)('sees the plain body, its type and the same headers: %s', async (description) => {
    const json = JSON.stringify({ description })
    for (const size of [1, 3, 7, 65_521]) {
      const res = await app().request(encoded(pieces(wrap(json), size), { 'content-length': String(wrap(json).length) }))
      // No length: the one that came counts the wire, and limitBody trusts a length.
      expect(await res.json()).toEqual({ text: json, type: 'application/json', length: null, key: 'mushi_test' })
    }
    expect(await (await at('/json', wrap(json))).json()).toEqual({ got: { description } })
  })

  it('any other request reaches it untouched, one that names the field in its text included', async () => {
    const body = wrap('{"a":1}')
    const plain = new Request(URL_, { method: 'POST', headers: { 'content-type': 'application/json', 'x-key': 'mushi_test' }, body })
    expect(unpackOnRead(plain)).toBe(plain)
    expect(((await (await app().request(plain)).json()) as { text: string }).text).toBe(body)
    const get = new Request(URL_, { headers: { 'content-type': ENCODED_BODY_TYPE } })
    expect(unpackOnRead(get)).toBe(get)
  })

  it.each([['no key', {}], ['a wrong key', { 'x-key': 'mushi_wrong' }]])('%s: 401 and not one byte of 8 MB is read', async (_name, headers) => {
    const sent = { bytes: 0 }
    const req = new Request('https://x.test/limited', { method: 'POST', headers: { 'content-type': ENCODED_BODY_TYPE, ...headers }, body: pieces(wrap('a'.repeat(8 * MB)), 65_521, sent), duplex: 'half' } as RequestInit)
    expect((await app().request(req)).status).toBe(401)
    await new Promise((r) => setTimeout(r, 20))
    expect(sent.bytes).toBe(0)
  })
})

it('decodes every byte value and every length as Buffer does', async () => {
  // latin1 so every byte appears in the base64 text; read back as bytes, not as text.
  for (let n = 0; n < 300; n++) {
    const raw = Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + n) % 256))
    const req = encoded(pieces(`{"${ENCODED_BODY_FIELD}":"${raw.toString('base64')}"}`, 1 + (n % 11)))
    expect(Buffer.from(await unpackOnRead(req).arrayBuffer()).equals(raw), String(n)).toBe(true)
  }
})

describe('a body that cannot be read', () => {
  const field = (v: string) => `{"${ENCODED_BODY_FIELD}":"${v}"}`
  const BAD: Array<[string, string, string]> = [
    ['encoded twice', wrap(wrap('{"a":1}')), 'ENCODED_TWICE'],
    ['encoded twice, with spaces', wrap(` { ${wrap('{"a":1}').slice(1)}`), 'ENCODED_TWICE'],
    ['a second field', `{"${ENCODED_BODY_FIELD}":"e30=","a":1}`, 'BAD_ENCODED_BODY'],
    ['not base64', field('****'), 'BAD_ENCODED_BODY'],
    ['padding only', field('===='), 'BAD_ENCODED_BODY'],
    ['three characters of padding', field('Y==='), 'BAD_ENCODED_BODY'],
    ['a letter that is not base64', field('YWF_'), 'BAD_ENCODED_BODY'],
    ['a wide letter', field('YWF保'), 'BAD_ENCODED_BODY'],
    ['one letter short', field('YWF'), 'BAD_ENCODED_BODY'],
    ['padding in the middle', field(`YQ==${'YWFh'.repeat(20)}`), 'BAD_ENCODED_BODY'],
    ['cut off', wrap('{"a":1}').slice(0, -5), 'BAD_ENCODED_BODY'],
    ['no end', wrap('{"a":1}').slice(0, -2), 'BAD_ENCODED_BODY'],
    ['not text', `{"${ENCODED_BODY_FIELD}":7}`, 'BAD_ENCODED_BODY'],
    ['an ordinary body under this type', '{"description":"x"}', 'BAD_ENCODED_BODY'],
    ['no JSON at all', 'hello', 'BAD_ENCODED_BODY'],
  ]
  it.each(BAD)('%s: the same 400 from every kind of route, readable in a browser', async (_name, body, code) => {
    for (const path of ['/json', '/swallows', '/limited'])
      for (const size of [1, 65_521]) {
        const res = await at(path, pieces(body, size), { origin: 'https://app.test' })
        expect(res.headers.get('access-control-allow-origin')).toBe('https://app.test')
        expect(await error(res), path).toMatchObject({ status: 400, code })
      }
  })

  it('stops the route: it writes nothing, and nothing reaches the error handler and so Sentry', async () => {
    onError.mockClear()
    wrote.mockClear()
    for (const path of ['/json', '/swallows', '/limited']) for (const [, body] of BAD) await at(path, pieces(body, 7))
    await new Promise((r) => setTimeout(r, 20))
    expect(wrote).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    await at('/swallows', wrap('{"a":1}'))
    expect(wrote).toHaveBeenCalledTimes(1)
  })

  it('a connection that breaks is not called a bad body', async () => {
    const broken = new ReadableStream({ pull: (ctl) => ctl.error(new Error('reset')) }, { highWaterMark: 0 })
    expect((await at('/json', broken)).status).toBe(500)
  })
})

describe('a body sent as JSON that is not JSON', () => {
  const JSON_ = 'application/json; charset=utf-8'
  const NOT_JSON = { status: 400, code: 'INVALID_JSON', message: 'The request body is not valid JSON.' }
  it.each(['/json', '/swallows', '/limited'])('is a 400 at %s, also with an own limit, and the route writes nothing', async (path) => {
    wrote.mockClear()
    for (const body of ['{"a":1', "{'a':1}", 'a=1']) {
      const res = await at(path, body, { 'content-type': JSON_, origin: 'https://app.test' })
      expect(res.headers.get('access-control-allow-origin')).toBe('https://app.test')
      expect(await error(res)).toEqual(NOT_JSON)
    }
    expect(await error(await at(path, wrap('{"a":1')))).toEqual(NOT_JSON)
    expect(wrote).not.toHaveBeenCalled()
  })

  it('the key check comes first', async () => {
    expect((await at('/swallows', '{', { 'content-type': JSON_, 'x-key': 'no' })).status).toBe(401)
  })

  it('leaves to the route: no body, spaces only, valid JSON and another type', async () => {
    for (const [body, type, got] of [['', JSON_, {}], [' \n', JSON_, {}], ['{"a":1}', JSON_, { a: 1 }], ['null', JSON_, null], ['a=1', 'application/x-www-form-urlencoded', {}], ['{"a":1}', 'text/plain', { a: 1 }]] as const) {
      const res = await at('/swallows', body, { 'content-type': type })
      expect([res.status, await res.json()]).toEqual([200, { got }])
    }
  })

  it('leaves the text to a route that reads it itself, such as a signed webhook', async () => {
    const res = await app().request(new Request(URL_, { method: 'POST', headers: { 'content-type': JSON_, 'x-key': 'mushi_test' }, body: '{"a":1' }))
    expect(await res.json()).toMatchObject({ text: '{"a":1' })
  })
})

describe('the size', () => {
  const json = (bytes: number) => JSON.stringify({ t: 'a'.repeat(bytes - 8) })

  it('is the route\'s own limit, counted on the plain body, and the rest is read away', async () => {
    expect((await at('/limited', wrap(json(BODY_LIMITS.sdk)))).status).toBe(200)
    const sent = { bytes: 0 }
    const long = wrap(json(BODY_LIMITS.sdk * 20))
    const res = await at('/limited', pieces(long, 65_520, sent))
    expect(await error(res)).toEqual({ status: 413, ...bodyTooLargeError('sdk') })
    expect(sent.bytes).toBe(long.length)
    expect(await error(await at('/limited', wrap(json(BODY_LIMITS.sdk + 1))))).toMatchObject({ status: 413 })
  })

  it('ends at the largest JSON body of any route where a route has no limit', async () => {
    const res = await at('/json', pieces(wrap(json(BODY_LIMITS.reportBatch + 1)), 4 * MB))
    expect(await error(res)).toEqual({ status: 413, ...bodyTooLargeError('reportBatch') })
  })

  it('decodes a report of the largest size in a small part of the 2 seconds of CPU a call has', async () => {
    const started = process.cpuUsage()
    const text = await unpackOnRead(encoded(wrap(json(BODY_LIMITS.report)))).text()
    const used = process.cpuUsage(started)
    expect(text.length).toBe(BODY_LIMITS.report)
    expect((used.user + used.system) / 1000).toBeLessThan(1000)
  })
})

describe('between two of our functions', () => {
  const forward = async (req: Request) => {
    const sent: { headers?: Headers; body?: string } = {}
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent.headers = init.headers as Headers
      sent.body = await new Response(init.body).text()
      return new Response('{}')
    }) as unknown as typeof fetch
    await proxyToFunction(req, 'api-ext', '/v1/admin/ask-mushi/messages', { supabaseUrl: 'https://ref.supabase.co', fetchImpl })
    return sent
  }

  it('api passes the body on as it came, not decoded', async () => {
    const body = wrap(JSON.stringify({ message: TEXTS[0] }))
    const sent = await forward(unpackOnRead(encoded(body)))
    expect(sent.body).toBe(body)
    expect(sent.headers?.get('content-type')).toBe(ENCODED_BODY_TYPE)
    expect(sent.headers?.get('x-key')).toBe('mushi_test')
  })

  it('a body the first function cannot read is refused by the second, not by the first', async () => {
    expect((await forward(unpackOnRead(encoded('hello')))).body).toBe('hello')
  })

  it('without a key: api reads nothing itself, and the next function answers 401 before reading', async () => {
    const sent = { bytes: 0 }
    const outer = new Hono()
    outer.use('*', decodeBody() as never)
    outer.post('*', (c) => proxyToFunction(c.req.raw, 'api-ext', '/v1/x', { supabaseUrl: 'https://ref.supabase.co', fetchImpl: ((url: string, init: RequestInit) => app().request(new Request(url.replace(/.*\/v1\/x$/, 'https://x.test/limited'), init))) as unknown as typeof fetch }))
    const res = await outer.request(new Request('https://x.test/v1/x', { method: 'POST', headers: { 'content-type': ENCODED_BODY_TYPE }, body: pieces(wrap('a'.repeat(8 * MB)), 65_521, sent), duplex: 'half' } as RequestInit))
    expect(res.status).toBe(401)
    expect(sent.bytes).toBe(0)
  })

  const html = () => new Response('<html></html>', { status: 403, headers: { 'content-type': 'text/html; charset=UTF-8' } })
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer k' }, body: JSON.stringify({ evidence: TEXTS[2] }) }

  it('postToFunction sends once more, encoded, only when the answer is not from us', async () => {
    const doFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(html()).mockResolvedValueOnce(Response.json({ ok: true }, { status: 202 }))
    expect((await postToFunction('https://x/classify-report', init, doFetch)).status).toBe(202)
    const second = doFetch.mock.calls[1]![1]!
    expect(second.headers).toMatchObject({ 'Content-Type': ENCODED_BODY_TYPE, Authorization: 'Bearer k' })
    expect(await unpackOnRead(new Request(URL_, second)).text()).toBe(init.body)

    for (const own of [Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 }), new Response('x', { status: 500 })]) {
      const once = vi.fn<typeof fetch>().mockResolvedValue(own)
      expect(await postToFunction('https://x/classify-report', init, once)).toBe(own)
      expect(once).toHaveBeenCalledTimes(1)
    }
  })

  it('Stage 1 hands over with it, and Stage 2 reads after its own caller check', () => {
    const src = (p: string) => readFileSync(resolve(FUNCTIONS, p), 'utf8')
    expect(src('fast-filter/index.ts')).toContain('await postToFunction(`${supabaseUrl}/functions/v1/classify-report`')
    const stage2 = src('classify-report/index.ts')
    expect(stage2.indexOf('requireServiceRoleAuth(req)')).toBeGreaterThan(-1)
    expect(stage2.indexOf('requireServiceRoleAuth(req)')).toBeLessThan(stage2.indexOf('unpackOnRead(req)'))
  })
})

describe('every API function takes it on all its routes', () => {
  it.each(['api', 'api-ext', 'api-more', 'api-loop', 'api-repo', 'api-work'])('%s', (fn) => {
    const src = readFileSync(resolve(FUNCTIONS, fn, 'index.ts'), 'utf8')
    const at = src.indexOf("app.use('/v1/*', decodeBody())")
    expect(at).toBeGreaterThan(-1)
    // Before the first route or forward, and (in api) after the last cors(), so a refusal is readable in a browser.
    const from = src.indexOf('const app = new Hono')
    const first = src.slice(from).search(/^(register\w+\(app|forwardTo\w*\(\[|app\.(get|post|put|patch|delete|all)\()/m)
    expect(at).toBeLessThan(from + first)
    expect(at).toBeGreaterThan(src.lastIndexOf('  cors({'))
  })
})

// Why the clients may send a report encoded without asking first (ADR 0155, point 7).
it('a report route that does not decode refuses the form as a report without its fields', () => {
  const asRead = { projectId: 'p', ...(JSON.parse(sdk.encodeBody('{"description":"x"}')) as object) }
  expect(reportSubmissionSchema.safeParse(asRead).success).toBe(false)
})
