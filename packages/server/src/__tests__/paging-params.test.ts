/** limit, offset and page are whole numbers on every route. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { describe, expect, it } from 'vitest'
import { wholeNumberPaging } from '../../supabase/functions/_shared/paging-params.ts'

const FN = join(__dirname, '../../supabase/functions')
const app = new Hono()
app.use('*', cors({ origin: '*' }))
app.use('*', wholeNumberPaging())
app.get('/list', (c) => c.json({ ok: true, limit: c.req.query('limit') ?? null }))
const get = (query: string) => app.request(`/list${query}`, { headers: { Origin: 'https://an-app.example' } })

describe('paging parameters', () => {
  it.each(['?limit=abc', '?limit=NaN', '?limit=undefined', '?limit=1e9', '?limit=2.5', '?offset=x', '?page=two'])('%s is a 400 the caller can read', async (query) => {
    const res = await get(query)
    expect(res.status).toBe(400)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error).toEqual({ code: 'VALIDATION_ERROR', message: `${query.slice(1).split('=')[0]} must be a whole number.` })
  })

  it.each(['', '?limit=', '?limit=20', '?limit=0', '?limit=-5', '?limit=100000&offset=40&page=3', '?status=abc'])('"%s" goes to the route', async (query) => {
    expect((await get(query)).status).toBe(200)
  })

  it('runs in all five functions; in api after every cors()', () => {
    for (const fn of ['api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work']) {
      expect(readFileSync(join(FN, fn, 'index.ts'), 'utf8'), fn).toContain("app.use('*', wholeNumberPaging())")
    }
    const api = readFileSync(join(FN, 'api/index.ts'), 'utf8')
    expect(api.indexOf("app.use('*', wholeNumberPaging())")).toBeGreaterThan(api.lastIndexOf('cors({'))
  })
})
