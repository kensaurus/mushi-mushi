/**
 * FILE: apps/admin/src/lib/shellBatch.test.ts
 * PURPOSE: MB-089: the shell's reads of a page load go out as one request, each caller gets its own
 *          answer as its line arrives, and the shell never depends on the batch route.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: { access_token: 'test-token', expires_at: 9_999_999_999 } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))
vi.mock('@sentry/react', () => ({ addBreadcrumb: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock('./env', () => ({
  RESOLVED_API_URL: 'https://api.test',
  RESOLVED_SUPABASE_URL: 'https://supabase.test',
  RESOLVED_SUPABASE_ANON_KEY: 'anon',
}))

const SHELL = 'https://api.test/v1/admin/workspace/shell'
const json = (data: unknown, status = 200) => new Response(JSON.stringify({ ok: status < 400, data }), { status })
const line = (path: string, data: unknown, status = 200) =>
  `${JSON.stringify({ path, status, body: status < 400 ? { ok: true, data } : { ok: false, error: { code: 'DB_ERROR', message: 'down' } } })}\n`

let calls: string[] = []
/** Batch calls get `onShell`; every other call answers with its own path. */
function stubFetch(onShell: (asked: string[]) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url)
    return url.startsWith(SHELL) ? onShell(new URL(url).searchParams.getAll('get')) : json({ direct: url.replace('https://api.test', '') })
  }))
}
const shellCalls = () => calls.filter((u) => u.startsWith(SHELL)).length

async function load() {
  const { apiFetch } = await import('./supabase')
  return {
    apiFetch,
    org: () => apiFetch('/v1/org', { scope: 'none' }),
    projects: () => apiFetch('/v1/admin/projects'),
    setup: () => apiFetch('/v1/admin/setup', { scope: 'enumeration' }),
  }
}

describe('shell batch', () => {
  beforeEach(() => {
    vi.resetModules()
    calls = []
    localStorage.clear()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('reads asked for together share one request, and each gets its own answer', async () => {
    stubFetch((asked) => new Response(asked.map((p) => line(p, { batched: p })).join('')))
    const { org, projects, setup } = await load()
    const got = await Promise.all([org(), projects(), setup()])
    expect(calls).toHaveLength(1)
    expect(got.map((r) => r.data)).toEqual([{ batched: '/v1/org' }, { batched: '/v1/admin/projects' }, { batched: '/v1/admin/setup' }])
  })

  it('what "Needs you" in the menu reads goes with the shell, Home\'s full answer does not', async () => {
    stubFetch((asked) => new Response(asked.map((p) => line(p, { batched: p })).join('')))
    const { apiFetch } = await load()
    const app = '/v1/admin/projects/00000000-0000-4000-8000-000000000001'
    await Promise.all([`${app}/home?view=needs`, `${app}/security-line`, `${app}/held-fixes?view=counts`, `${app}/home`].map((p) => apiFetch(p)))
    expect(shellCalls()).toBe(1)
    expect(calls.filter((u) => !u.startsWith(SHELL))).toEqual([`https://api.test${app}/home`])
  })

  it('a slow read never holds the others back, also when a line arrives in two pieces', async () => {
    let out!: ReadableStreamDefaultController<Uint8Array>
    stubFetch(() => new Response(new ReadableStream<Uint8Array>({ start: (c) => { out = c } })))
    const { org, projects } = await load()
    const [first, second] = [org(), projects()]
    await vi.waitFor(() => expect(out).toBeDefined())
    const enc = new TextEncoder()
    const text = line('/v1/org', { n: 1 })
    out.enqueue(enc.encode(text.slice(0, 12)))
    out.enqueue(enc.encode(text.slice(12)))
    expect((await first).data).toEqual({ n: 1 })
    out.enqueue(enc.encode(line('/v1/admin/projects', { n: 2 })))
    out.close()
    expect((await second).data).toEqual({ n: 2 })
  })

  it('one failed read fails alone: no second request for it', async () => {
    stubFetch(() => new Response(line('/v1/org', { n: 1 }) + line('/v1/admin/projects', null, 503)))
    const { org, projects } = await load()
    const [a, b] = await Promise.all([org(), projects()])
    expect(a.ok).toBe(true)
    expect(b).toMatchObject({ ok: false, error: { code: 'DB_ERROR' } })
    expect(calls).toHaveLength(1)
  })

  for (const [name, answer] of [
    ['an API without the route', () => json(null, 404)],
    ['a server failure', () => json(null, 503)],
    ['a dropped connection', () => Promise.reject(new TypeError('network'))],
    ['a missing line', () => new Response(line('/v1/other', 1))],
  ] as Array<[string, () => Response | Promise<Response>]>) {
    it(`${name}: each read goes out on its own, and the batch is left alone for a while`, async () => {
      stubFetch(answer)
      const { org, projects, setup, apiFetch } = await load()
      const got = await Promise.all([org(), projects()])
      expect(got.map((r) => r.data)).toEqual([{ direct: '/v1/org' }, { direct: '/v1/admin/projects' }])
      await Promise.all([setup(), apiFetch('/v1/admin/billing')])
      expect(shellCalls()).toBe(1)
      expect(calls).toHaveLength(5)
    })
  }

  it('a single read, a reload and a page read are sent as before', async () => {
    stubFetch(() => json(null, 500))
    const { org, apiFetch } = await load()
    await org()
    await Promise.all([
      apiFetch('/v1/admin/projects', { cache: 'no-store' }),
      apiFetch('/v1/admin/setup', { scope: 'enumeration', cache: 'no-store' }),
      apiFetch('/v1/admin/reports'),
    ])
    expect(shellCalls()).toBe(0)
  })

  it('the batched reads and their scopes are the server\'s', () => {
    const table = (file: string) => /const SHELL_READS[^=]*= \{([\s\S]*?)\n\}/.exec(readFileSync(resolve(__dirname, file), 'utf8'))?.[1]
    const server = table('../../../../packages/server/supabase/functions/api/routes/workspace-nav-meta.ts')
    expect(server).toBeTruthy()
    expect(table('./shellBatch.ts')).toBe(server)
    const line = (name: string, file: string) => new RegExp(`const ${name} = .*`).exec(readFileSync(resolve(__dirname, file), 'utf8'))?.[0].split(' = ')[1]
    for (const [mine, theirs] of [['APP_SHELL_READ', 'APP_SHELL_READ'], ['MAX_READS', 'SHELL_MAX_READS']] as const) {
      expect(line(mine, './shellBatch.ts'), mine).toBeTruthy()
      expect(line(mine, './shellBatch.ts'), mine).toBe(line(theirs, '../../../../packages/server/supabase/functions/api/routes/workspace-nav-meta.ts'))
    }
  })
})
