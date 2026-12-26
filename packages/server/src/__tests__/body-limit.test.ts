/**
 * Each way in listed here has a size limit (body-limit.ts): over it the answer is 413
 * with a plain sentence, up to it nothing changes. Without a key nothing is read.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono, type Context } from 'hono'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/ci-ingest-key.ts', () => ({ requireCiIngestKey: () => async (_c: unknown, next: () => Promise<void>) => { await next() } }))
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', async (original) => ({ ...(await original<object>()), claimIpRateLimit: async () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), ensureSentry: vi.fn(), withSentry: (_name: unknown, fn?: unknown) => fn ?? _name, sentryHonoErrorHandler: () => new Response('error', { status: 500 }) }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (original) => {
  const check = async (c: Context, next: () => Promise<void>) => {
    if (!c.req.header('x-key')) return c.json({ ok: false }, 401)
    c.set('projectId', 'p1')
    c.set('apiKeyScopes', ['report:write', 'mcp:write', 'runner:write', 'ops:write'])
    await next()
  }
  const scope = () => async (_c: unknown, next: () => Promise<void>) => { await next() }
  return { ...(await original<object>()), jwtAuth: check, apiKeyAuth: check, adminOrApiKey: () => check, requireApiKeyScope: scope }
})

const { BODY_LIMITS, limitBody, withinBodyLimit } = await import('../../supabase/functions/_shared/body-limit.ts')
type WayIn = keyof typeof BODY_LIMITS
const { decodeBody, ENCODED_BODY_TYPE } = await import('../../supabase/functions/_shared/encoded-body.ts')

const URL_ = 'https://api.test/in'
/** A body that arrives in pieces and names no length. */
function pieces(total: number, sent = { bytes: 0 }): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull(ctl) {
      if (sent.bytes >= total) return ctl.close()
      const size = Math.min(64 * 1024, total - sent.bytes)
      sent.bytes += size
      ctl.enqueue(new Uint8Array(size).fill(97))
    },
  })
}
const stream = (url: string, body: ReadableStream, headers: Record<string, string> = {}) =>
  new Request(url, { method: 'POST', headers, body, duplex: 'half' } as RequestInit)
const declared = (url: string, bytes: number) => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(bytes) }, body: '{}' })

describe('withinBodyLimit', () => {
  it('a declared length up to the limit passes, one byte more does not', async () => {
    const ok = declared(URL_, BODY_LIMITS.sdk)
    expect(await withinBodyLimit(ok, 'sdk')).toBe(ok)
    expect(await withinBodyLimit(declared(URL_, BODY_LIMITS.sdk + 1), 'sdk')).toBeNull()
  })

  it('without a length the bytes are counted, and a body over the limit is read away', async () => {
    const all = await withinBodyLimit(stream(URL_, pieces(BODY_LIMITS.sdk)), 'sdk')
    expect((await all!.arrayBuffer()).byteLength).toBe(BODY_LIMITS.sdk)
    const sent = { bytes: 0 }
    expect(await withinBodyLimit(stream(URL_, pieces(BODY_LIMITS.sdk * 20, sent)), 'sdk')).toBeNull()
    expect(sent.bytes).toBe(BODY_LIMITS.sdk * 20)
  })

  it('a body without a length keeps its bytes, method, address and headers', async () => {
    const bytes = new Uint8Array([0, 255, 254, 128, 10])
    const req = await withinBodyLimit(stream(`${URL_}?project=1`, new Blob([bytes]).stream(), { 'x-signature': 'abc' }), 'sdk')
    expect(new Uint8Array(await req!.arrayBuffer())).toEqual(bytes)
    expect([req!.method, req!.url, req!.headers.get('x-signature')]).toEqual(['POST', `${URL_}?project=1`, 'abc'])
  })

  it('a request without a body passes', async () => {
    const get = new Request(URL_)
    expect(await withinBodyLimit(get, 'sdk')).toBe(get)
  })
})

describe('limitBody', () => {
  const app = new Hono()
  app.use('/in', async (c, next) => { c.header('Access-Control-Allow-Origin', '*'); await next() })
  app.use('/in', limitBody('sdk'))
  app.post('/in', async (c) => c.json({ length: JSON.stringify(await c.req.json()).length }))

  it('answers 413 in a plain sentence, and a browser may read it', async () => {
    const res = await app.fetch(declared(URL_, BODY_LIMITS.sdk + 1))
    expect(res.status).toBe(413)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(await res.json()).toEqual({ ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'This request is too large. At most 256 KB can be sent here.' } })
  })

  it('the route still reads the body, with and without a length', async () => {
    expect(await (await app.fetch(new Request(URL_, { method: 'POST', body: '{"a":1}' }))).json()).toEqual({ length: 7 })
    expect(await (await app.fetch(stream(URL_, new Blob(['{"a":1}']).stream()))).json()).toEqual({ length: 7 })
  })
})

describe('the limits', () => {
  it('are at least three times the largest request seen (bytes, 16 to 23 December 2026)', () => {
    const seen: Partial<Record<WayIn, number>> = { report: 1_005_814, github: 804_695, sdk: 7_639, coverage: 46_838, slack: 5_885, cloudwatch: 3_903, sentry: 2_938, ci: 271_996, mcp: 850, stripe: 2 }
    for (const [way, bytes] of Object.entries(seen)) expect(BODY_LIMITS[way as WayIn], way).toBeGreaterThanOrEqual(bytes * 3)
  })

  it('leave room for all the SDK sends: a report of 4 MB, ten pictures, a voice clip of 8 MB as text', () => {
    expect(BODY_LIMITS.report).toBeGreaterThan(4 * 1024 * 1024)
    // The report schema takes a picture of 2,100,000 characters, a batch ten reports.
    expect(BODY_LIMITS.reportBatch).toBeGreaterThan(10 * 2_100_000 * 1.2)
    expect(BODY_LIMITS.voice).toBeGreaterThan(Math.ceil((8 * 1024 * 1024) / 3) * 4)
  })

  it('leave room for the longest texts the schemas take, at three bytes a character', () => {
    const text = (chars: number) => '\u3042'.repeat(chars)
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength
    // ai-scan.ts: 2,000 findings, 500 tools, 20 notes.
    const finding = bytes({ ruleId: text(60), file: text(300), line: 10_000_000, subject: text(200), message: text(600) }) + 1
    const tool = bytes({ [text(200)]: 'a'.repeat(128) })
    expect(BODY_LIMITS.ci).toBeGreaterThan(2000 * finding + 500 * tool + 20 * bytes(text(300)) + 1024)
    // ux-captures.ts: 60 pages, each with at most 60,000 bytes of facts.
    expect(BODY_LIMITS.ci).toBeGreaterThan(60 * 60_000 + 1024 * 1024)
    // ux-capture-coverage.ts: a map of 600 KB, counted in characters.
    expect(BODY_LIMITS.coverage).toBeGreaterThan(3 * 600 * 1024)
    // sync.ts and codebase.ts: one source file a call.
    expect(BODY_LIMITS.report).toBeGreaterThan(3 * bytes({ filePath: text(1000), source: text(600_000) }))
  })
})

describe('every way in', () => {
  const app = new Hono()
  app.use('/v1/*', decodeBody()) // as in the five API functions
  const send = new Map<string, (req: Request) => Response | Promise<Response>>()
  const ROUTES: Array<[method: string, path: string, way: WayIn]> = [
    ['POST', '/v1/webhooks/sentry', 'sentry'],
    ['POST', '/v1/webhooks/sentry/seer', 'sentry'],
    ['POST', '/v1/webhooks/github', 'github'],
    ['POST', '/v1/webhooks/slack/events', 'slack'],
    ['POST', '/v1/webhooks/slack/commands', 'slack'],
    ['POST', '/v1/webhooks/fine-tuning/openai', 'fineTuning'],
    ['POST', '/v1/webhooks/tremendous', 'tremendous'],
    ['POST', '/v1/ops/slack/commands', 'slack'],
    ['POST', '/v1/ops/slack/interactions', 'slack'],
    ['POST', '/v1/ops/events', 'sdk'],
    ['POST', '/v1/reports', 'report'],
    ['POST', '/v1/reports/batch', 'reportBatch'],
    ['POST', '/v1/admin/projects/p1/reports', 'report'],
    ['POST', '/v1/intake/voice', 'voice'],
    ['POST', '/v1/sdk/discovery', 'sdk'],
    ['POST', '/v1/sdk/activity', 'sdk'],
    ['POST', '/v1/sdk/session', 'sdk'],
    ['POST', '/v1/sdk/me/consent', 'sdk'],
    ['POST', '/v1/sdk/me/payout/onboard', 'sdk'],
    ['POST', '/v1/reporter/reports/r1/reply', 'sdk'],
    ['POST', '/v1/reporter/reports/r1/reopen', 'sdk'],
    ['PUT', '/v1/reporter/notification-prefs', 'sdk'],
    ['POST', '/v1/reporter/push-subscriptions', 'sdk'],
    ['POST', '/v1/ingest/spans', 'ci'],
    ['POST', '/v1/ingest/metrics', 'ci'],
    ['POST', '/v1/ingest/runner', 'ci'],
    ['POST', '/v1/ingest/radar', 'ci'],
    ['POST', '/v1/ingest/recipe', 'ci'],
    ['POST', '/v1/ingest/recipe/events', 'ci'],
    ['POST', '/v1/ingest/recipe/csv', 'ci'],
    ['POST', '/v1/sourcemaps', 'sourcemap'],
    ['POST', '/v1/sdk/assistant', 'sdk'],
    ['POST', '/v1/ingest/ai-scan', 'ci'],
    ['PATCH', '/v1/sync/reports/r1', 'report'],
    ['POST', '/v1/sync/reports/r1/reply', 'report'],
    ['POST', '/v1/sync/codebase/upload', 'report'],
    ['POST', '/v1/admin/codebase/upload', 'report'],
    ['POST', '/v1/a2a/tasks', 'sdk'],
    ['POST', '/v1/intake/voice/upload-url', 'sdk'],
    ['POST', '/v1/intake/voice/v1/confirm', 'sdk'],
    ['POST', '/v1/intake/voice/v1/cancel', 'sdk'],
    ['POST', '/v1/content-quality', 'sdk'],
    ['POST', '/v1/content-quality/callback', 'sdk'],
    ['POST', '/v1/admin/auth/token', 'sdk'],
    ['POST', '/v1/mcp-oauth/register', 'sdk'],
    ['POST', '/v1/mcp-oauth/token', 'sdk'],
    ['POST', '/v1/public/production-check', 'sdk'],
    ['POST', '/v1/cli/auth/device/start', 'sdk'],
    ['POST', '/v1/cli/auth/device/token', 'sdk'],
    ['DELETE', '/v1/reporter/push-subscriptions', 'sdk'],
    ['POST', '/v1/ux/captures', 'ci'],
    ['POST', '/v1/ux/captures/build-ready', 'sdk'],
    ['POST', '/v1/ux/captures/r1/coverage', 'coverage'],
    ['PUT', '/v1/admin/projects/p1/ux-scorecard/r1', 'ci'],
    ['PUT', '/v1/admin/projects/p1/ux-runs/r1', 'ci'],
    ['PUT', '/v1/admin/projects/p1/fresh-eyes/r1', 'ci'],
    ['POST', '/v1/worker/claims/c1/recheck', 'ci'],
    ['POST', '/v1/admin/projects/p1/recipe/changes', 'recipeChange'],
    ['POST', '/v1/admin/orgs/o1/portfolio/changes', 'portfolioChange'],
    ['POST', '/v1/admin/inventory/p1/gates/run', 'ci'],
    ['POST', '/v1/admin/projects/p1/upkeep/items', 'ci'],
    ['POST', '/v1/admin/projects/p1/upkeep/jobs/j1/prove', 'ci'],
  ]
  const FUNCTIONS: Array<[name: string, way: WayIn]> = [
    ['webhooks-github-indexer', 'github'],
    ['webhooks-linear', 'linear'],
    ['webhooks-linear-agent', 'linear'],
    ['slack-interactions', 'slack'],
    ['stripe-webhooks', 'stripe'],
    ['cursor-webhook', 'cursor'],
    ['mcp', 'mcp'],
  ]

  beforeAll(async () => {
    const served: Array<(req: Request) => Promise<Response>> = []
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://db.test' : 'fake') }, serve: (fn: never) => { served.push(fn) } }
    const at = '../../supabase/functions'
    for (const file of ['public', 'fine-tuning', 'slack-events', 'ops', 'intake-voice', 'report-file', 'rewards', 'sessions', 'reporter-prefs', 'ci-runner-ingest', 'radar', 'recipe-ingest', 'tester-marketplace', 'sdk-assistant', 'ai-scan', 'sync', 'codebase', 'a2a-tasks', 'content-quality', 'discovery', 'mcp-oauth', 'production-check', 'cli-auth', 'ux-captures', 'ux-capture-build', 'ux-capture-coverage', 'ux-scorecard', 'ux-runs', 'fresh-eyes', 'work', 'recipe-changes', 'inventory', 'upkeep']) {
      const mod = (await import(`${at}/api/routes/${file}.ts`)) as Record<string, unknown>
      for (const [name, fn] of Object.entries(mod)) if (/^register\w*Routes?$/.test(name)) (fn as (a: Hono) => void)(app)
    }
    for (const [name] of FUNCTIONS) {
      served.length = 0
      await import(`${at}/${name}/index.ts`)
      send.set(name, served.at(-1)!)
    }
  }, 120_000)

  /** Every route with a limit, read from the source: a new one that is not in ROUTES fails here, and so gets all the tests below. */
  it('is in the list, with its limit', () => {
    const dir = resolve(__dirname, '../../supabase/functions/api/routes')
    const missing: string[] = []
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      for (const line of readFileSync(resolve(dir, file), 'utf8').split('\n').filter((l) => l.includes("limitBody('"))) {
        const [, method, path, way] = /\.(post|put|patch|delete)\('([^']+)',.*limitBody\('(\w+)'\)/.exec(line) ?? []
        const at = new RegExp(`^${path?.replace(/:\w+/g, '[^/]+')}$`)
        if (!ROUTES.some(([m, p, w]) => m === method?.toUpperCase() && at.test(p) && w === way)) missing.push(line.trim())
      }
    }
    expect(missing).toEqual([])
  })

  it('has its limit on the route that answers, so no body is read and then forwarded', () => {
    for (const fn of ['api', 'api-ext', 'api-more', 'api-loop', 'api-repo', 'api-work'])
      expect(readFileSync(resolve(__dirname, '../../supabase/functions', fn, 'index.ts'), 'utf8'), fn).not.toMatch(/limitBody|withinBodyLimit/)
  })

  it('reads a refused body away at the entrance of each function that can get a large one', () => {
    const webhooks = ['webhooks-github-indexer', 'stripe-webhooks', 'telegram-webhook', 'cursor-webhook', 'slack-interactions', 'webhooks-linear', 'webhooks-linear-agent', 'webhooks-cloudwatch']
    for (const fn of ['api', 'api-ext', 'api-more', 'api-loop', 'api-repo', 'api-work', 'mcp', ...webhooks, 'classify-report', 'inventory-gates'])
      expect(readFileSync(resolve(__dirname, '../../supabase/functions', fn, 'index.ts'), 'utf8'), fn).toMatch(/Deno\.serve\(\s*answerAfterBody\(/)
  })

  it.each(ROUTES)('%s %s', async (method, path, way) => {
    const send = (bytes: number) => app.fetch(new Request(`https://api.test${path}`, { method, headers: { 'x-key': 'fake', 'content-length': String(bytes) }, body: '{}' }))
    const res = await send(BODY_LIMITS[way] + 1)
    expect(res.status).toBe(413)
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/^This request is too large\. At most \d+ [KM]B can be sent here\.( Send the apps in several requests\.)?$/)
    expect((await send(BODY_LIMITS[way])).status).not.toBe(413)
  })

  const NO_KEY = /webhooks|slack|callback|oauth|\/auth\/|\/public\//
  it.each(ROUTES.filter(([, path]) => !NO_KEY.test(path)))('%s %s reads nothing without a key', async (method, path) => {
    const sent = { bytes: 0 }
    const res = await app.fetch(new Request(`https://api.test${path}`, { method, body: pieces(1024 * 1024, sent), duplex: 'half' } as RequestInit))
    expect(res.status).toBe(401)
    expect(sent.bytes).toBeLessThanOrEqual(64 * 1024)
  })

  // The same body sent encoded (ADR 0155): no byte without a key, and the same limit on the plain text.
  const encoded = (path: string, method: string, headers: Record<string, string>, sent: { bytes: number }, chars: number) => {
    const wire = [new TextEncoder().encode('{"mushiBase64":"'), new TextEncoder().encode('"}')] as const
    const body = new ReadableStream<Uint8Array>(
      {
        pull(ctl) {
          if (sent.bytes === 0) ctl.enqueue(wire[0])
          if (sent.bytes >= chars) {
            ctl.enqueue(wire[1])
            return ctl.close()
          }
          const size = Math.min(256 * 1024, chars - sent.bytes)
          sent.bytes += size
          ctl.enqueue(new Uint8Array(size).fill(65))
        },
      },
      { highWaterMark: 0 },
    )
    return app.fetch(new Request(`https://api.test${path}`, { method, headers: { 'content-type': ENCODED_BODY_TYPE, ...headers }, body, duplex: 'half' } as RequestInit))
  }

  it.each(ROUTES.filter(([, path]) => !NO_KEY.test(path)))('%s %s, encoded: not one byte without a key', async (method, path) => {
    const sent = { bytes: 0 }
    expect((await encoded(path, method, {}, sent, 8 * 1024 * 1024)).status).toBe(401)
    expect(sent.bytes).toBe(0)
  })

  it.each(ROUTES.filter(([, path, way]) => !/webhooks|slack/.test(path) && way !== 'sourcemap'))('%s %s, encoded: the same limit, and the rest is read away, up to 32 MB', async (method, path, way) => {
    const sent = { bytes: 0 }
    const res = await encoded(path, method, { 'x-key': 'fake' }, sent, BODY_LIMITS[way] * 4)
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } })
    const most = 32 * 1024 * 1024
    expect(sent.bytes).toBeGreaterThanOrEqual(Math.min(BODY_LIMITS[way] * 4, most))
    expect(sent.bytes).toBeLessThanOrEqual((BODY_LIMITS[way] * 4) / 3 + most + 512 * 1024)
  })

  it.each(FUNCTIONS)('%s', async (name, way) => {
    const req = (bytes: number) => new Request(`https://edge.test/${name}?project=1000000a-0000-4000-8000-000000000000`, { method: 'POST', headers: { 'content-length': String(bytes), 'content-type': 'application/json' }, body: '{}' })
    const res = await send.get(name)!(req(BODY_LIMITS[way] + 1))
    expect(res.status).toBe(413)
    expect(JSON.stringify(await res.json())).toContain('This request is too large. At most')
    const sent = { bytes: 0 }
    const total = BODY_LIMITS[way] + 1024 * 1024
    const long = new Request(req(0).url, { method: 'POST', headers: { 'content-length': String(total) }, body: pieces(total, sent), duplex: 'half' } as RequestInit)
    expect((await send.get(name)!(long)).status).toBe(413)
    expect(sent.bytes).toBe(total)
  })
})
