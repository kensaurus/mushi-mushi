/**
 * The host gives no answer to a sender whose larger body nobody reads. So a body that is
 * refused, or was never read, is read away before the answer goes out, and nothing of it is
 * kept. A body that a route read or handed on is left alone.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultBodyLimit, limitBody, withinBodyLimit } from '../../supabase/functions/_shared/body-limit.ts'
import { proxyToFunction } from '../../supabase/functions/_shared/edge-proxy.ts'
import { decodeBody, ENCODED_BODY_TYPE } from '../../supabase/functions/_shared/encoded-body.ts'
import { answerAfterBody, discardBody, readBodyCapped } from '../../supabase/functions/_shared/read-body-capped.ts'

const MB = 1024 * 1024
const PIECE = 64 * 1024

/** A body that arrives only when asked for. `sent` counts its bytes and says whether the end was seen. */
interface Sent { bytes: number; ended: boolean; cancelled: boolean }
let sent: Sent
beforeEach(() => { sent = { bytes: 0, ended: false, cancelled: false } })
afterEach(() => { vi.useRealTimers() })

function body(total: number, opts: { stopAt?: number; head?: string } = {}): ReadableStream<Uint8Array> {
  return new ReadableStream(
    {
      pull(ctl) {
        if (opts.stopAt !== undefined && sent.bytes >= opts.stopAt) return new Promise<void>(() => {})
        if (sent.bytes >= total) {
          sent.ended = true
          return ctl.close()
        }
        const piece = new Uint8Array(Math.min(PIECE, total - sent.bytes)).fill(65)
        if (sent.bytes === 0 && opts.head) piece.set(new TextEncoder().encode(opts.head))
        sent.bytes += piece.length
        ctl.enqueue(piece)
      },
      cancel() {
        sent.cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
}

const app = new Hono()
app.use('*', decodeBody())
app.use('*', defaultBodyLimit())
app.use('/key/*', async (c, next) => (c.req.header('x-key') ? next() : c.json({ ok: false }, 401)))
app.post('/key/plain', async (c) => c.json({ length: (await c.req.text()).length }))
app.post('/key/own', limitBody('sdk'), async (c) => c.json({ length: (await c.req.text()).length }))
app.post('/key/capped', async (c) => ((await readBodyCapped(c.req.raw, MB)) === null ? c.json({ ok: false }, 413) : c.json({ ok: true })))
app.post('/key/throws', () => { throw new Error('boom') })
let forwardedBytes = 0
app.post('/key/forward', (c) =>
  proxyToFunction(c.req.raw, 'api-loop', '/v1/x', {
    supabaseUrl: 'https://db.test',
    // As fetch does: it takes the body at once, and the answer may come while the body still goes out.
    fetchImpl: (async (_url: string, init: RequestInit) => {
      const reader = (init.body as ReadableStream<Uint8Array>).getReader()
      const count = async () => {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) return
          forwardedBytes += value.byteLength
          await new Promise((r) => setTimeout(r, 0))
        }
      }
      const all = count()
      return new Response(new ReadableStream({ async start(ctl) { await all; ctl.enqueue(new TextEncoder().encode(String(forwardedBytes))); ctl.close() } }))
    }) as unknown as typeof fetch,
  }),
)
const serve = answerAfterBody((req) => app.fetch(req))
const post = (path: string, stream: ReadableStream, headers: Record<string, string> = {}) =>
  serve(new Request(`https://api.test${path}`, { method: 'POST', headers: { 'x-key': 'fake', ...headers }, body: stream, duplex: 'half' } as RequestInit))
const size = (bytes: number) => ({ 'content-length': String(bytes) })
const ENCODED = { 'content-type': ENCODED_BODY_TYPE }

describe('an answer given before the body was read', () => {
  const NO_KEY = { 'x-key': '' }
  it.each<[string, number, string, Record<string, string>]>([
    ['401 without a key', 401, '/key/plain', NO_KEY],
    ['401 without a key, encoded', 401, '/key/plain', { ...NO_KEY, ...ENCODED }],
    ['404 for an unknown route', 404, '/nowhere', {}],
    ['413, declared, default limit', 413, '/key/plain', size(3 * MB)],
    ['413, undeclared, default limit', 413, '/key/plain', {}],
    ['413, declared, own limit', 413, '/key/own', size(3 * MB)],
    ['413, undeclared, own limit', 413, '/key/own', {}],
    ['413, a route that counts itself', 413, '/key/capped', {}],
    ['500, a route that throws', 500, '/key/throws', {}],
  ])('%s: the whole body is read away first', async (_name, status, path, headers) => {
    const res = await post(path, body(3 * MB), headers)
    expect([res.status, sent.bytes, sent.ended]).toEqual([status, 3 * MB, true])
  })

  it('an encoded body over a limit, or one that cannot be decoded, is read away as it came', async () => {
    // 'A' is base64, so this decodes until the limit; the end of it does not and must not change the answer.
    const long = await post('/key/own', body(3 * MB, { head: '{"mushiBase64":"' }), ENCODED)
    expect([long.status, sent.bytes, sent.ended]).toEqual([413, 3 * MB, true])
    sent = { bytes: 0, ended: false, cancelled: false }
    const bad = await post('/key/plain', body(3 * MB), ENCODED)
    expect([bad.status, sent.bytes, sent.ended]).toEqual([400, 3 * MB, true])
  })

  it('a handler that fails outside its routes still has the body read away', async () => {
    const fails = answerAfterBody(() => Promise.reject(new Error('boom')))
    await expect(fails(new Request('https://api.test/', { method: 'POST', body: body(MB), duplex: 'half' } as RequestInit))).rejects.toThrow('boom')
    expect(sent.bytes).toBe(MB)
  })

  it('a function without that entrance reads it away in withinBodyLimit', async () => {
    const req = new Request('https://edge.test/', { method: 'POST', headers: size(3 * MB), body: body(3 * MB), duplex: 'half' } as RequestInit)
    expect(await withinBodyLimit(req, 'linear')).toBeNull()
    expect([sent.bytes, sent.ended]).toEqual([3 * MB, true])
  })
})

describe('it ends', () => {
  it('at 32 MB, and lets the sender go', async () => {
    const res = await post('/nowhere', body(100 * MB))
    expect([res.status, sent.bytes, sent.cancelled]).toEqual([404, 32 * MB, true])
  })

  it.each([['/nowhere', 404, {}], ['/key/own', 413, size(3 * MB)], ['/key/own', 413, {}], ['/key/plain', 413, {}]] as Array<[string, number, Record<string, string>]>)(
    'after 10 seconds in all when the sender stops half way: %s %i %o',
    async (path, status, headers) => {
      vi.useFakeTimers()
      let res: Response | undefined
      const answer = post(path, body(4 * MB, { stopAt: 2.5 * MB }), headers).then((r) => (res = r))
      await vi.advanceTimersByTimeAsync(9_900)
      expect(res).toBeUndefined()
      await vi.advanceTimersByTimeAsync(200)
      await answer
      expect([res!.status, sent.bytes]).toEqual([status, 2.5 * MB])
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('when the sender goes away, without an error', async () => {
    const gone = new ReadableStream<Uint8Array>({ pull: (ctl) => ctl.error(new Error('connection closed')) }, { highWaterMark: 0 })
    expect((await post('/nowhere', gone)).status).toBe(404)
  })
})

describe('a body in use is left alone', () => {
  it('one that a route read: nothing is read twice', async () => {
    const read = vi.spyOn(ReadableStreamDefaultReader.prototype, 'read')
    const req = new Request('https://api.test/key/plain', { method: 'POST', headers: { 'x-key': 'fake' }, body: '{"a":1}' })
    expect(await (await serve(req)).json()).toEqual({ length: 7 })
    const reads = read.mock.calls.length
    await discardBody(req)
    expect(read.mock.calls.length).toBe(reads)
    read.mockRestore()
    expect(await (await post('/key/plain', body(MB), size(MB))).json()).toEqual({ length: MB })
    expect(sent.bytes).toBe(MB)
  })

  it.each([['with a length', size(3 * MB)], ['without a length', {}], ['encoded', ENCODED]] as Array<[string, Record<string, string>]>)(
    'one that goes on to another function, %s: every byte arrives there, and the answer streams',
    async (_name, headers) => {
      forwardedBytes = 0
      const res = await post('/key/forward', body(3 * MB), headers)
      // The answer is here while the body still goes out.
      expect(forwardedBytes).toBeLessThan(3 * MB)
      expect(await res.text()).toBe(String(3 * MB))
    },
  )

  it('one that somebody is still reading', async () => {
    const req = new Request('https://api.test/', { method: 'POST', body: body(MB), duplex: 'half' } as RequestInit)
    const reader = req.body!.getReader()
    await discardBody(req)
    expect(sent.bytes).toBe(0)
    reader.releaseLock()
  })

  it('a request without a body has nothing to wait for', async () => {
    const res = await serve(new Request('https://api.test/nowhere'))
    expect(res.status).toBe(404)
  })
})
