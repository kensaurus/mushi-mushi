/** Every 429 says when to ask again, and a browser on another origin can read it. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { describe, expect, it } from 'vitest'
import { retryAfterOnLimits, secondsToUtcMidnight } from '../../supabase/functions/_shared/retry-after.ts'

const FN = join(__dirname, '../../supabase/functions')

const app = new Hono()
app.use('/admin/*', cors({ origin: '*', exposeHeaders: ['X-Request-Id'] }))
app.use('/sdk/*', cors({ origin: '*' }))
app.use('*', retryAfterOnLimits())
app.get('/sdk/plain', (c) => c.json({ ok: false }, 429))
app.get('/sdk/known', (c) => {
  c.header('Retry-After', '3600')
  return c.json({ ok: false }, 429)
})
app.get('/sdk/raw', () => new Response('{}', { status: 429 }))
app.get('/sdk/forwarded', async () => await fetch('data:application/json,{}').then((r) => new Response(r.body, { status: 429 })))
app.get('/sdk/fine', (c) => c.json({ ok: true }))
app.get('/admin/plain', (c) => c.json({ ok: false }, 429))

const get = (path: string) => app.request(path, { headers: { Origin: 'https://an-app.example' } })

describe('Retry-After on a limit', () => {
  it.each(['/sdk/plain', '/sdk/raw', '/sdk/forwarded'])('%s: says a minute when the route does not know better', async (path) => {
    const res = await get(path)
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })

  it('keeps what the route said, and the headers already exposed', async () => {
    expect((await get('/sdk/known')).headers.get('Retry-After')).toBe('3600')
    expect((await get('/admin/plain')).headers.get('Access-Control-Expose-Headers')).toBe('X-Request-Id, Retry-After')
  })

  it('leaves every other answer alone', async () => {
    const res = await get('/sdk/fine')
    expect(res.headers.has('Retry-After')).toBe(false)
    expect(res.headers.has('Access-Control-Expose-Headers')).toBe(false)
  })

  it('runs in all five functions; in api after every cors()', () => {
    for (const fn of ['api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work']) {
      expect(readFileSync(join(FN, fn, 'index.ts'), 'utf8'), fn).toContain("app.use('*', retryAfterOnLimits())")
    }
    const api = readFileSync(join(FN, 'api/index.ts'), 'utf8')
    expect(api.indexOf("app.use('*', retryAfterOnLimits())")).toBeGreaterThan(api.lastIndexOf('cors({'))
  })

  it('a day limit ends at 00:00 UTC', () => {
    expect(secondsToUtcMidnight(new Date('2026-12-31T23:59:30Z'))).toBe(30)
    expect(secondsToUtcMidnight(new Date('2026-12-23T00:00:00Z'))).toBe(86_400)
  })
})
