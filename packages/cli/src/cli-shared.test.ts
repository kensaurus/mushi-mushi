import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiCall, nextStep, type ApiError } from './cli-shared.js'

const config = { apiKey: 'k', endpoint: 'https://api.test', projectId: 'p' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('apiCall error shapes', () => {
  it('keeps a well-formed error and its details', async () => {
    const error = { code: 'ORG_REQUIRED', message: 'pick one', organizations: [{ id: 'o1' }] }
    vi.stubGlobal('fetch', async () => jsonResponse(400, { ok: false, error }))
    expect(await apiCall('/x', config)).toEqual({ ok: false, httpStatus: 400, error })
  })

  it('flattens a zod flatten() object', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(400, { ok: false, error: { formErrors: [], fieldErrors: { version: ['Required'] } } }))
    expect(await apiCall('/x', config)).toEqual({ ok: false, httpStatus: 400, error: { code: 'VALIDATION_ERROR', message: 'version: Required' } })
  })

  it('never yields undefined fields when the error is missing', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(502, { ok: false }))
    const r = await apiCall('/x', config)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('HTTP_502')
      expect(r.error.message).toContain('502')
    }
  })
})

describe('apiCall', () => {
  it('normalizes { ok: false, error: "text" } and records the status', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(500, { ok: false, error: 'boom' }))
    const r = await apiCall('/x', config)
    expect(r).toEqual({ ok: false, httpStatus: 500, error: { code: 'HTTP_500', message: 'boom' } })
  })

  it('strips a trailing slash from an env-supplied endpoint', async () => {
    const fetchMock = vi.fn(async (_url: string) => jsonResponse(200, { ok: true, data: {} }))
    vi.stubGlobal('fetch', fetchMock)
    await apiCall('/v1/x', { ...config, endpoint: 'https://api.test/functions/v1/api/' })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.test/functions/v1/api/v1/x')
  })

  it('passes a successful envelope through untouched', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(200, { ok: true, data: { a: 1 }, delivery: { n: 2 } }))
    expect(await apiCall('/x', config)).toEqual({ ok: true, data: { a: 1 }, delivery: { n: 2 } })
  })

  it('honours a per-call timeout longer than the default', async () => {
    vi.useFakeTimers()
    let aborted = false
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          aborted = true
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
        setTimeout(() => resolve(jsonResponse(200, { ok: true, data: 'slow' })), 30_000)
      }))
    const pending = apiCall('/slow', config, {}, { timeoutMs: 60_000 })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await pending).toEqual({ ok: true, data: 'slow' })
    expect(aborted).toBe(false)
  })

  it('times out at the per-call limit and says how long it waited', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      }))
    const pending = apiCall('/slow', config, {}, { timeoutMs: 5_000 })
    await vi.advanceTimersByTimeAsync(5_000)
    const r = await pending
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('TIMEOUT')
      expect(r.error.message).toContain('5s')
    }
  })
})

describe('apiCall never sends the key over plain http:// to another machine', () => {
  it.each(['http://api.example.com', 'http://mushi.local/functions/v1/api', 'http://localhost.evil.test', 'http://127.0.0.1.nip.io'])(
    'refuses %s without a request',
    async (endpoint) => {
      const seen: string[] = []
      vi.stubGlobal('fetch', async (url: string) => {
        seen.push(String(url))
        return jsonResponse(200, { ok: true, data: {} })
      })
      const r = await apiCall('/v1/admin/reports', { ...config, endpoint })
      expect(seen).toEqual([])
      expect(r).toMatchObject({ ok: false, error: { code: 'INSECURE_ENDPOINT' } })
    },
  )

  it.each(['http://localhost:54321/functions/v1/api', 'http://127.0.0.1:8080', 'http://[::1]:3000', 'https://api.example.com'])(
    'sends to %s',
    async (endpoint) => {
      const seen: string[] = []
      vi.stubGlobal('fetch', async (url: string) => {
        seen.push(String(url))
        return jsonResponse(200, { ok: true, data: {} })
      })
      expect((await apiCall('/x', { ...config, endpoint })).ok).toBe(true)
      expect(seen).toHaveLength(1)
    },
  )
})

// ADR 0155: a body that is not accepted as plain JSON.
describe('a body that does not get through', () => {
  const hostPage = () => new Response('<html></html>', { status: 403, headers: { 'content-type': 'text/html' } })
  const init = { method: 'POST', body: JSON.stringify({ comment: 'The page stays white. 😀' }) }

  it('is sent once more, encoded, with the same key', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(hostPage()).mockResolvedValueOnce(jsonResponse(200, { encoded_body: true })).mockResolvedValueOnce(jsonResponse(200, { ok: true, data: 1 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await apiCall('/v1/x', config, init)).toEqual({ ok: true, data: 1 })
    expect(fetchMock.mock.calls[1]![0]).toBe(`${config.endpoint}/health`)
    const second = fetchMock.mock.calls[2]![1]!
    expect(second.headers).toMatchObject({ 'Content-Type': 'application/json; encoded=base64', 'X-Mushi-Api-Key': 'k' })
    expect(Buffer.from((JSON.parse(String(second.body)) as { mushiBase64: string }).mushiBase64, 'base64').toString('utf8')).toBe(init.body)
  })

  it('refused twice: the message does not blame the key', async () => {
    vi.stubGlobal('fetch', async () => hostPage())
    const r = await apiCall('/v1/x', config, init)
    expect(r).toMatchObject({ ok: false, httpStatus: 403, error: { code: 'HOST_REFUSED' } })
    if (!r.ok) expect(r.error.message).toContain("not accepted on the way to Mushi Mushi")
  })

  it('the CLI carries the same code as @mushi-mushi/core', () => {
    const code = (path: string) =>
      readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/^\/\*\*[\s\S]*?\*\//, '').replace(/^export /gm, '')
    expect(code('./encoded-body.ts')).toBe(code('../../core/src/encoded-body.ts'))
  })
})

describe('what an error says to do next', () => {
  afterEach(() => vi.unstubAllEnvs())
  const err = (code: string, httpStatus?: number, message = 'x'): ApiError => ({ ok: false, error: { code, message }, ...(httpStatus ? { httpStatus } : {}) })
  const WRITE = 'This API key has "report:write", "mcp:read" but this needs "mcp:write".'
  const READ = 'This API key has "report:write" but this needs one of "mcp:read", "mcp:write".'

  it('names one command for a key that was refused, and says where that key comes from', () => {
    vi.stubEnv('MUSHI_API_KEY', '')
    expect(nextStep(err('INVALID_API_KEY', 401), 'p-1')).toBe('sign in again: npx mushi-mushi login --project-id p-1')
    vi.stubEnv('MUSHI_API_KEY', 'mushi_old')
    expect(nextStep(err('INVALID_API_KEY', 401), 'p-1')).toMatch(/MUSHI_API_KEY in this terminal/)
  })

  it('asks for the wider sign-in only when the narrow one would not do', () => {
    vi.stubEnv('MUSHI_API_KEY', '')
    expect(nextStep(err('INSUFFICIENT_SCOPE', 403, WRITE), 'p-1')).toContain('npx mushi-mushi login --upgrade-scope --project-id p-1')
    expect(nextStep(err('INSUFFICIENT_SCOPE', 403, READ))).not.toContain('--upgrade-scope')
    // Merging is a switch on the key: a new sign-in would not help.
    expect(nextStep(err('INSUFFICIENT_SCOPE', 403, 'merging a fix needs "fixes:merge"'))).toBeNull()
  })

  it('has a next step for no connection, a busy and a broken server, and none for the rest', () => {
    for (const e of [err('NETWORK_ERROR'), err('TIMEOUT'), err('RATE_LIMITED', 429), err('HTTP_502', 502)]) expect(nextStep(e)).toBeTruthy()
    expect(nextStep(err('VALIDATION_ERROR', 400))).toBeNull()
  })

  it('names the server it could not reach', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
    expect(await apiCall('/x', config)).toMatchObject({ ok: false, error: { code: 'NETWORK_ERROR', message: 'could not reach https://api.test (fetch failed)' } })
  })

  it('does not print the web page a gateway answers with', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', { status: 502, headers: { 'content-type': 'text/html' } }))
    const r = await apiCall('/x', config)
    expect(r.ok ? '' : r.error.message).toBe('the server answered 502 with a web page instead of data')
  })

  it('does not call an empty answer a web page', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 502 }))
    const r = await apiCall('/x', config)
    expect(r.ok ? '' : r.error.message).toBe('the server answered 502 with nothing in it')
  })
})
