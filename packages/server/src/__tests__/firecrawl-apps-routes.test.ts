/**
 * FILE: packages/server/src/__tests__/firecrawl-apps-routes.test.ts
 * PURPOSE: GET /v1/admin/firecrawl/apps, the one read behind the Firecrawl table on /credits. It names
 *          only apps that the person can open in the active team (the real access rules run here), gives
 *          the same values as the three per-app routes, and says which part it could not read.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const T = 'a0000000-0000-4000-8000-0000000000a1'
const U = 'a0000000-0000-4000-8000-0000000000a2'
const MEMBER = 'c0000000-0000-4000-8000-000000000001'
const VIEWER = 'c0000000-0000-4000-8000-000000000002'
const OWNER = 'c0000000-0000-4000-8000-000000000003'
const P1 = 'b0000000-0000-4000-8000-000000000001'
const P2 = 'b0000000-0000-4000-8000-000000000002'
const FOREIGN = 'b0000000-0000-4000-8000-0000000000f1'

let db: FakeDb
let currentUser = MEMBER
let unreadable = ''

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', currentUser)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, timingSafeEqual: (a: string, b: string) => a === b, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/firecrawl.ts', () => ({
  resolveFirecrawl: async (_db: unknown, id: string) => (id === P1 ? { key: 'fc' } : null),
  firecrawlMapOwnSite: async () => [],
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const routes = '../../supabase/functions/api/routes'
  app = new Hono()
  ;(await import(`${routes}/firecrawl-apps.ts`)).registerFirecrawlAppsRoutes(app as never)
  ;(await import(`${routes}/site-watch.ts`)).registerSiteWatchRoutes(app as never)
  ;(await import(`${routes}/site-audit.ts`)).registerSiteAuditRoutes(app as never)
  ;(await import(`${routes}/search-rank.ts`)).registerSearchRankRoutes(app as never)
})

beforeEach(() => {
  currentUser = MEMBER
  unreadable = ''
  const finding = (audit: string, n: number, resolved: string | null = null) => ({ id: `${audit}-${n}`, audit_id: audit, rule: `r${n}`, pages: n, resolved_at: resolved })
  const check = (keyword: string, day: number, rank: number | null) => ({ keyword_id: keyword, checked_at: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z`, rank })
  db = makeFakeDb(
    {
      projects: [
        { id: P1, organization_id: T, owner_id: OWNER },
        { id: P2, organization_id: T, owner_id: OWNER },
        { id: FOREIGN, organization_id: U, owner_id: OWNER },
      ],
      organization_members: [{ organization_id: T, user_id: MEMBER, role: 'member' }],
      project_members: [{ project_id: P2, user_id: VIEWER, role: 'viewer' }],
      site_watches: [
        { id: 'w1', project_id: P1, base_url: 'https://one.example/app/', page_limit: 25, last_error: null, last_checked_at: '2026-12-22T00:00:00Z' },
        { id: 'wf', project_id: FOREIGN, base_url: 'https://foreign.example', page_limit: 25 },
      ],
      site_watch_pages: [],
      project_settings: [{ project_id: P2, crawler_base_url: 'https://two.example' }],
      story_map_runs: [],
      site_audits: [{ id: 'a1', project_id: P1, enabled: true, base_url: 'https://one.example', page_limit: 200, cadence_days: 7 }],
      site_audit_findings: [finding('a1', 1), finding('a1', 2), finding('a1', 3, '2026-12-20T00:00:00Z')],
      search_rank_keywords: [{ id: 'k1', project_id: P1, query: 'thai words', country: 'US', last_rank: 2, created_at: '2026-12-01' }],
      search_rank_history: [check('k1', 8, 9), check('k1', 22, 2), check('k1', 15, 5)],
    },
    { failRead: (table: string) => (table === unreadable ? 'read failed' : null) },
  )
})

async function get(path: string, team = T) {
  const res = await app.request(path, { headers: { 'X-Mushi-Org-Id': team } })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}
const ids = (r: { json: Record<string, any> }) => (r.json.data.apps as Array<{ projectId: string }>).map((a) => a.projectId).sort()
const PATH = '/v1/admin/firecrawl/apps'

describe('who sees which app', () => {
  it('a team member sees the apps of the active team and no other', async () => {
    expect(ids(await get(PATH))).toEqual([P1, P2])
    expect(ids(await get(PATH, U))).toEqual([])
  })

  it('someone who was given one app sees that app', async () => {
    currentUser = VIEWER
    expect(ids(await get(PATH))).toEqual([P2])
  })

  it('an app that the person cannot open in this team is not found by its id', async () => {
    for (const id of [FOREIGN, 'nonsense']) expect((await get(`${PATH}?project_id=${id}`)).status).toBe(404)
    currentUser = VIEWER
    expect((await get(`${PATH}?project_id=${P1}`)).status).toBe(404)
    expect(ids(await get(`${PATH}?project_id=${P2}`))).toEqual([P2])
  })
})

describe('what it says about an app', () => {
  it('the same as the three routes for one app', async () => {
    for (const id of [P1, P2]) {
      const [all, watch, audit, ranks] = await Promise.all([
        get(`${PATH}?project_id=${id}`),
        get(`/v1/admin/projects/${id}/site-watch`),
        get(`/v1/admin/projects/${id}/site-audit`),
        get(`/v1/admin/projects/${id}/search-ranks`),
      ])
      const one = all.json.data.apps[0]
      expect(one.watch).toEqual(watch.json.data.watch)
      expect(one.suggestedUrl).toBe(watch.json.data.suggestedUrl)
      expect(one.firecrawlReady).toBe(watch.json.data.firecrawlReady)
      expect(one.audit).toEqual(audit.json.data.audit)
      expect(one.auditFindings).toBe(audit.json.data.findings.length)
      expect(one.rankTarget).toBe(ranks.json.data.target)
      // The page draws the last rank and its move: two checks of the longer history.
      expect(one.ranks).toEqual(ranks.json.data.keywords.map((k: { history: unknown[] }) => ({ ...k, history: k.history.slice(0, 2) })))
      expect(one.failed).toEqual([])
    }
    const one = (await get(`${PATH}?project_id=${P1}`)).json.data.apps[0]
    expect(one).toMatchObject({ auditFindings: 2, rankTarget: 'one.example/app', firecrawlReady: true })
    expect(one.ranks[0].history.map((h: { rank: number }) => h.rank)).toEqual([2, 5])
  })

  it('names the part it could not read and keeps the others', async () => {
    for (const [table, part] of [['site_watches', 'watch'], ['site_audits', 'audit'], ['site_audit_findings', 'audit'], ['search_rank_keywords', 'ranks'], ['search_rank_history', 'ranks']] as const) {
      unreadable = table
      const one = (await get(`${PATH}?project_id=${P1}`)).json.data.apps[0]
      expect(one.failed, table).toEqual([part])
      if (part !== 'watch') expect(one.watch.base_url).toBe('https://one.example/app/')
      if (part !== 'audit') expect(one.audit.id).toBe('a1')
    }
  })
})
