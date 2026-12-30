/**
 * library-modernizer: one call per repo. The weekly run did every repo in one worker and was
 * ended in the middle (HTTP 546) on 2026-12-13 and 2026-12-20. Runs the real handler with the
 * database, the registry and the model faked, and the sweep with a fake caller and clock.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { reposThisWeek, runSweep, stepCaller, SWEEP_MAX, type CallStep } from '../../supabase/functions/library-modernizer/steps.ts'

const h = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Response | Promise<Response>),
  db: null as unknown,
  logError: vi.fn(),
  llm: vi.fn(),
  authorized: true,
}))

vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: { child: () => ({ info: vi.fn(), warn: vi.fn(), error: h.logError }) } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ ensureSentry: () => {}, sentryHonoErrorHandler: (e: Error) => { throw e } }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => (h.authorized ? null : new Response('no', { status: 401 })) }))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({ LlmFailoverError: class extends Error {}, withAnthropicOrOpenAi: h.llm }))
vi.mock('../../supabase/functions/_shared/firecrawl.ts', () => ({ firecrawlScrapeChangelog: async () => { throw new Error('FIRECRAWL_NOT_CONFIGURED') } }))
vi.mock('../../supabase/functions/_shared/claude-messages.ts', () => ({ claudeGenerateObject: vi.fn() }))
vi.mock('../../supabase/functions/_shared/llm-usage.ts', () => ({ withLlmUsage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({ platformGithubTokenFor: async () => null }))
vi.mock('../../supabase/functions/_shared/experience-writeback.ts', () => ({ stampCheckFindingBreakdown: async () => {} }))
vi.mock('../../supabase/functions/_shared/modernization-dispatch-db.ts', () => ({ reconcileFixedFindings: async () => ({ resolved: 0, error: null }) }))

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const repo = (n: number) => ({ id: id(n), project_id: `p${n}`, repo_url: `https://github.com/acme/app${n}`, default_branch: 'main', is_primary: true, indexing_enabled: true })

function fakeDb(repos: Array<ReturnType<typeof repo>>) {
  const upserts: Array<Record<string, unknown>> = []
  return {
    upserts,
    from(table: string) {
      const eq: Array<[string, unknown]> = []
      const rows = () => (table === 'project_repos' ? repos.filter((r) => eq.every(([k, v]) => (r as Record<string, unknown>)[k] === v)) : [])
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'order', 'limit', 'update', 'in', 'like']) q[m] = () => q
      q.eq = (k: string, v: unknown) => { eq.push([k, v]); return q }
      q.upsert = (row: Record<string, unknown>) => { upserts.push(row); return q }
      q.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null })
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok)
      return q
    },
  }
}

const post = (body: unknown) => h.handler!(new Request('http://x/library-modernizer', { method: 'POST', body: JSON.stringify(body) }))
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

beforeAll(async () => {
  const env: Record<string, string> = { SUPABASE_URL: 'https://x.test', MUSHI_INTERNAL_CALLER_SECRET: 's' }
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] }, serve: (fn: typeof h.handler) => { h.handler = fn } })
  await import('../../supabase/functions/library-modernizer/index.ts')
})
beforeEach(() => {
  h.logError.mockReset()
  h.llm.mockReset()
  h.authorized = true
})
afterEach(() => {
  vi.stubGlobal('fetch', undefined)
})

describe('the weekly call', () => {
  it('hands every repo to a call of its own and does no repo itself', async () => {
    h.db = fakeDb([repo(1), repo(2), { ...repo(3), indexing_enabled: false }, repo(4)])
    const calls: Array<{ url: string; repoId: string; auth: string }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, repoId: (JSON.parse(init.body as string) as { repoId: string }).repoId, auth: (init.headers as Record<string, string>).Authorization! })
      return json({ ok: true, result: { scanned: 5, created: 1, skipped: null } })
    })
    const res = await post({ mode: 'sweep' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, processed: 3, failed: [], left: [] })
    expect(calls.map((c) => c.repoId).sort()).toEqual([id(1), id(2), id(4)])
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set(['https://x.test/functions/v1/library-modernizer']))
    expect(calls[0]!.auth).toBe('Bearer s')
    expect(h.llm).not.toHaveBeenCalled()
  })

  it('does the other repos when one worker is ended, and says the run is not complete', async () => {
    h.db = fakeDb([repo(1), repo(2), repo(3)])
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) =>
      (init.body as string).includes(id(2)) ? json({}, 546) : json({ ok: true, result: { scanned: 1, created: 0, skipped: null } }))
    const res = await post({ mode: 'sweep' })
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ ok: false, processed: 2, failed: [{ repoId: id(2), why: 'cut' }] })
    expect(h.logError).toHaveBeenCalledWith('modernizer sweep incomplete', expect.objectContaining({ failed: [{ repoId: id(2), why: 'cut' }] }))
  })
})

describe('the call for one repo', () => {
  it('checks that repo only, and reads one small registry document per dependency', async () => {
    const db = fakeDb([repo(1), repo(2)])
    h.db = db
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      if (url.includes('api.github.com')) return new Response(JSON.stringify({ dependencies: { alpha: '^1.0.0', '@s/beta': '^2.0.0' } }))
      return json(url.includes('alpha') ? { version: '3.0.0' } : { version: '2.4.0' })
    })
    h.llm.mockResolvedValue({ result: { findings: [{ name: 'alpha', currentVersion: 'x', suggestedVersion: 'y', severity: 'minor', summary: 'New major release of alpha.' }] } })
    const res = await post({ repoId: id(1) })
    expect(await res.json()).toEqual({ ok: true, result: { scanned: 1, created: 0, skipped: null } })
    expect(urls.filter((u) => u.includes('api.github.com')).every((u) => u.includes('/acme/app1/'))).toBe(true)
    expect(urls.filter((u) => u.includes('registry.npmjs.org')).sort()).toEqual([
      'https://registry.npmjs.org/@s%2fbeta/latest',
      'https://registry.npmjs.org/alpha/latest',
    ])
    expect(db.upserts).toEqual([expect.objectContaining({ repo_id: id(1), dep_name: 'alpha', current_version: '^1.0.0', suggested_version: '3.0.0' })])
  })

  it('skips a repo that was unlinked or paused since, and refuses anything that is no id', async () => {
    h.db = fakeDb([{ ...repo(1), indexing_enabled: false }])
    expect(await (await post({ repoId: id(1) })).json()).toMatchObject({ ok: true, result: { skipped: 'repo_gone' } })
    expect((await post({ repoId: 'all' })).status).toBe(400)
    expect((await post({ repoId: null })).status).toBe(400)
  })

  it('is refused without the internal secret', async () => {
    h.authorized = false
    expect((await post({ repoId: id(1) })).status).toBe(401)
  })
})

describe('runSweep', () => {
  const ids = Array.from({ length: 12 }, (_, i) => id(i))
  const done = { is: 'done' as const, result: { scanned: 0, created: 0, skipped: null } }

  it('does one repo after the other, and starts none it cannot wait for', async () => {
    let now = 0
    let busy = 0
    const ends: number[] = []
    const call: CallStep = async (_id, waitMs) => {
      expect(++busy).toBe(1)
      expect(waitMs).toBeGreaterThanOrEqual(45_000)
      ends.push(now + waitMs)
      await Promise.resolve()
      busy--
      now += 20_000
      return done
    }
    const out = await runSweep(ids, call, () => now)
    // Every wait ends inside the 140 s, and what did not fit is named.
    expect(Math.max(...ends)).toBeLessThanOrEqual(140_000)
    expect(out.done.map((d) => d.repoId)).toEqual(ids.slice(0, 5))
    expect(out.left).toEqual(ids.slice(5))
  })

  it('stops when the platform allows no more calls, and names the repos not done', async () => {
    let n = 0
    const out = await runSweep(ids, async () => (++n > 4 ? { is: 'limited' } : done))
    expect(out).toMatchObject({ failed: [], left: ids.slice(4) })
    expect(n).toBe(5)
  })
})

describe('reposThisWeek', () => {
  const week = 7 * 24 * 3600 * 1000
  const sweeps = (all: string[], weeks: number) => Array.from({ length: weeks }, (_, w) => reposThisWeek(all, w * week))

  it('takes every repo while they fit, and starts with another one each week', () => {
    const nine = Array.from({ length: 9 }, (_, i) => id(i))
    const nineWeeks = sweeps(nine, 9)
    for (const s of nineWeeks) expect([...s].sort()).toEqual(nine)
    expect(new Set(nineWeeks.map((s) => s[0])).size).toBe(9)
    expect(reposThisWeek([], 5 * week)).toEqual([])
  })

  it('comes round to each repo when there are more than one sweep takes', () => {
    const many = Array.from({ length: SWEEP_MAX * 2 + 5 }, (_, i) => id(i))
    const three = sweeps(many, 3)
    expect(three[0]).toHaveLength(SWEEP_MAX)
    expect(new Set(three.flat()).size).toBe(many.length)
  })

  it('comes round to each repo when a sweep has time for a few of those it takes', () => {
    for (const n of [SWEEP_MAX * 2, SWEEP_MAX + 12, SWEEP_MAX * 2 + 5]) {
      const many = Array.from({ length: n }, (_, i) => id(i))
      expect(new Set(sweeps(many, 24).flatMap((s) => s.slice(0, 5))).size).toBe(n)
    }
  })
})

describe('stepCaller', () => {
  const ask = (f: () => Promise<Response>) => stepCaller({ url: 'https://x.test', secret: 's' }, f as unknown as typeof fetch)(id(1), 1000)
  const named = (name: string) => Object.assign(new Error('x'), { name })

  it('tells an ended worker, a late one, a refused call and an error apart', async () => {
    expect(await ask(async () => json({}, 546))).toEqual({ is: 'cut' })
    expect(await ask(async () => json({}, 504))).toEqual({ is: 'late' })
    expect(await ask(async () => { throw named('TimeoutError') })).toEqual({ is: 'late' })
    expect(await ask(async () => { throw named('RateLimitError') })).toEqual({ is: 'limited' })
    expect(await ask(async () => json({}, 429))).toEqual({ is: 'limited' })
    expect(await ask(async () => json({ ok: false }, 401))).toEqual({ is: 'failed', why: 'HTTP 401' })
  })
})
