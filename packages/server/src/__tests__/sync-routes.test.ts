/**
 * /v1/sync/* (the CLI's API-key routes).
 *
 * - whoami ignored `error` on both counts and answered ok:true with zeros.
 * - stats counted only the nine pipeline statuses, so triaged / in_progress /
 *   verified / reopened reports (which the CLI's PATCH writes) were never in
 *   by_status.
 * - reports parsed ?limit / ?offset with parseInt and no fallback, so
 *   ?limit=abc put NaN into .range().
 * - reports put ( ) " from ?search straight into the .or() filter, so a
 *   search like "crash (android)" broke the PostgREST group.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb
let failing: string | null = null
let key: { scopes: string[]; browser_seen_at: string | null }

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', async () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('projectName', 'App')
    c.set('apiKeyScopes', key.scopes)
    c.set('apiKeyBrowserSignals', { last_seen_origin: null, browser_seen_at: key.browser_seen_at })
    await next()
  }
  return {
    ...(await vi.importActual<Record<string, unknown>>('../../supabase/functions/_shared/auth.ts')),
    apiKeyAuth: pass,
    adminOrApiKey: () => pass,
    requireApiKeyScope: () => async (_c: unknown, next: () => Promise<void>) => next(),
  }
})
// The account key may read project P only.
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callerCanAccessProject: async (_c: unknown, _db: unknown, _user: string, projectId: string) => ({
    allowed: projectId === P,
  }),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerSyncRoutes } = await import('../../supabase/functions/api/routes/sync.ts')
  app = new Hono()
  registerSyncRoutes(app as never)
})

beforeEach(() => {
  failing = null
  key = { scopes: ['mcp:read'], browser_seen_at: null }
  const reports = ['new', 'triaged', 'in_progress', 'verified', 'reopened', 'fixed'].map((status, i) => ({
    id: `r${i}`,
    project_id: P,
    status,
    lane: 'bug',
    severity: 'low',
    created_at: `2026-10-0${i + 1}`,
  }))
  db = makeFakeDb({ reports, fixes: [], lessons: [] }, { failRead: (t) => (t === failing ? 'connection reset' : null) })
})

async function get(path: string) {
  const res = await app.request(path)
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

describe('GET /v1/sync/whoami', () => {
  it.each([
    ['the key inside an app', { scopes: ['report:write'], browser_seen_at: null }],
    ['an agent key that a web page has sent', { scopes: ['mcp:read'], browser_seen_at: '2026-12-01' }],
  ])('%s learns its project, its name and its scopes, and nothing else', async (_name, k) => {
    key = k
    failing = 'reports' // not even read
    const res = await get('/v1/sync/whoami')
    expect(res).toEqual({ status: 200, json: { ok: true, data: { project_id: P, project_name: 'App', scopes: k.scopes } } })
  })

  it('a private agent key also gets the counts and the linked repos', async () => {
    const res = await get('/v1/sync/whoami')
    expect(res.json.data).toMatchObject({ scopes: ['mcp:read'], repo_urls: [], stats: { total_reports: 6, open_reports: 3 } })
  })

  it('answers 500 when the count reads fail', async () => {
    failing = 'reports'
    const res = await get('/v1/sync/whoami')
    expect(res.status).toBe(500)
    expect(res.json.ok).toBe(false)
  })

  it('answers 500 when the linked repos cannot be read', async () => {
    failing = 'project_repos'
    const res = await get('/v1/sync/whoami')
    expect(res.status).toBe(500)
    expect(res.json.ok).toBe(false)
  })

  it('returns the project linked repos, primary first, without blanks', async () => {
    db = makeFakeDb({
      reports: [],
      project_repos: [
        { project_id: P, repo_url: 'https://github.com/acme/web', is_primary: false, created_at: '2026-10-01' },
        { project_id: P, repo_url: 'https://github.com/acme/app', is_primary: true, created_at: '2026-10-05' },
        { project_id: P, repo_url: '  ', is_primary: false, created_at: '2026-10-06' },
        { project_id: 'other-project', repo_url: 'https://github.com/acme/other', is_primary: true, created_at: '2026-10-01' },
      ],
    })
    const res = await get('/v1/sync/whoami')
    expect(res.status).toBe(200)
    expect(res.json.data.repo_urls).toEqual(['https://github.com/acme/app', 'https://github.com/acme/web'])
  })

  it('returns an empty repo list when the project links none', async () => {
    const res = await get('/v1/sync/whoami')
    expect(res.status).toBe(200)
    expect(res.json.data.repo_urls).toEqual([])
  })
})

describe('GET /v1/admin/projects/:id/ingest-setup', () => {
  // The SDK route refuses account keys, so MCP diagnose_setup on one used to
  // fail with ORG_KEY_NOT_ALLOWED instead of diagnosing.
  it('gives an account key the ingest steps of a project it can read', async () => {
    db = makeFakeDb({
      reports: [{ id: 'r1', project_id: P, environment: {}, created_at: '2026-10-01' }],
      project_api_keys: [],
      projects: [{ id: P, name: 'App', slug: 'app' }],
    })
    const res = await get(`/v1/admin/projects/${P}/ingest-setup`)
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ project_id: P, project_name: 'App', project_slug: 'app', ready: false })
    const steps = Object.fromEntries((res.json.data.steps as Array<{ id: string; complete: boolean }>).map((s) => [s.id, s.complete]))
    // Steps count in order (R17, 2026-12-01): a report with no key and no SDK check-in does not tick step 4 yet.
    expect(steps).toMatchObject({ first_report_received: false, api_key_generated: false })
    expect(res.json.data.recent_report_count).toBe(1)
  })

  it('answers 404 for a project the key cannot read, and 400 for a non-UUID', async () => {
    expect((await get('/v1/admin/projects/2000000b-0000-4000-8000-000000000000/ingest-setup')).status).toBe(404)
    expect((await get('/v1/admin/projects/not-a-uuid/ingest-setup')).status).toBe(400)
  })
})

describe('GET /v1/sync/stats', () => {
  it('counts every status the constraint allows', async () => {
    const res = await get('/v1/sync/stats')
    expect(res.status).toBe(200)
    expect(res.json.data.by_status).toMatchObject({
      new: 1,
      triaged: 1,
      in_progress: 1,
      verified: 1,
      reopened: 1,
      fixed: 1,
      resolved: 0,
    })
  })
})

describe('GET /v1/sync/reports', () => {
  it('falls back to the default page for a non-numeric limit/offset', async () => {
    const res = await get('/v1/sync/reports?limit=abc&offset=-5')
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ limit: 20, offset: 0, total: 6 })
    expect(res.json.data.reports).toHaveLength(6)
  })

  it.each(['resolved', 'fixed'])('status=%s finds every fixed report, whatever word is stored', async (status) => {
    db.table('reports').push({ id: 'r-resolved', project_id: P, status: 'resolved' }, { id: 'r-completed', project_id: P, status: 'completed' })
    const res = await get(`/v1/sync/reports?status=${status}`)
    expect(res.json.data.reports.map((r: { id: string }) => r.id).sort()).toEqual(['r-completed', 'r-resolved', 'r5'])
    expect((await get('/v1/sync/reports?status=verified')).json.data.reports).toHaveLength(1)
  })

  it('keeps PostgREST or() syntax in a search out of the filter', async () => {
    // The fake cannot evaluate ilike inside or(), so record the filter string.
    const proto = Object.getPrototypeOf(db.from('reports')) as { or: (f: string) => unknown }
    const filters: string[] = []
    const spy = vi.spyOn(proto, 'or').mockImplementation(function (this: unknown, f: string) {
      filters.push(f)
      return this
    })
    try {
      const res = await get(`/v1/sync/reports?search=${encodeURIComponent('crash (android), "x" 100%_')}`)
      expect(res.status).toBe(200)
    } finally {
      spy.mockRestore()
    }
    expect(filters).toHaveLength(1)
    expect(filters[0]).not.toMatch(/[()"]/)
    expect(filters[0].split(',')).toHaveLength(2)
    expect(filters[0]).toContain('100\\%\\_')
  })
})

describe('GET /v1/sync/lessons/:id (mushi lessons show)', () => {
  // ADR 0089 §11: a lesson reaches the CLI only after an owner or admin approves it.
  const lesson = (id: string, approved_at: string | null) => ({
    id, project_id: P, rule_text: `rule ${id}`, anti_pattern: null, summary_paragraph: null, severity: 'warn',
    frequency: 3, last_reinforced_at: '2026-12-01', cluster_id: null, promoted_at: '2026-12-01', retired_at: null,
    approved_at, approved_by: approved_at ? 'u1' : null,
  })
  beforeEach(() => {
    db = makeFakeDb({ reports: [], fixes: [], lessons: [lesson('3a000000-0000-4000-8000-000000000001', '2026-12-02'), lesson('3b000000-0000-4000-8000-000000000001', null)] })
  })

  it('returns an approved lesson', async () => {
    const r = await get('/v1/sync/lessons/3a000000-0000-4000-8000-000000000001')
    expect(r.status).toBe(200)
    expect(r.json.data.rule_text).toBe('rule 3a000000-0000-4000-8000-000000000001')
  })

  it('answers 404 for a lesson waiting for approval', async () => {
    const r = await get('/v1/sync/lessons/3b000000-0000-4000-8000-000000000001')
    expect(r.status).toBe(404)
  })
})

describe('GET /v1/sync/reports/:id (mushi reports show)', () => {
  it('names the newest fix of the report', async () => {
    const id = '2000000a-0000-4000-8000-000000000000'
    const fix = (n: string, more = {}) => ({ id: n, project_id: P, report_id: id, created_at: '2026-12-01', ...more })
    db = makeFakeDb({
      reports: [{ id, project_id: P, status: 'fixing', created_at: '2026-12-01' }],
      fix_attempts: [fix('first'), fix('newest', { created_at: '2026-12-02' }), fix('of another report', { report_id: 'x', created_at: '2026-12-03' })],
    })
    expect((await get(`/v1/sync/reports/${id}`)).json.data.fix_id).toBe('newest')
  })
})

describe('PATCH /v1/sync/reports/:id', () => {
  const FIXED = '5a000000-0000-4000-8000-000000000001'
  beforeEach(() => {
    db.table('reports').push({ id: FIXED, project_id: P, status: 'fixed', severity: 'low' })
  })
  const patch = (body: unknown) =>
    app.request(`/v1/sync/reports/${FIXED}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

  it('refuses "verified" from a key: a person confirms that a fix works', async () => {
    const res = await patch({ status: 'verified', severity: 'high' })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'PERSON_ONLY', message: expect.stringContaining('A person confirms') } })
    expect(db.table('reports').find((r) => r.id === FIXED)).toMatchObject({ status: 'fixed', severity: 'low' })
  })

  it('still takes the other statuses', async () => {
    expect((await patch({ status: 'reopened' })).status).toBe(200)
    expect(db.table('reports').find((r) => r.id === FIXED)).toMatchObject({ status: 'reopened' })
  })
})
