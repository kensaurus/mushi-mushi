/**
 * FILE: ux-site-check.test.ts
 * PURPOSE: Screens' "Check my site": which pages a check takes (same origin,
 *          at most 25, never sign-out or delete links), the facts a scrape
 *          gives, the job's next step and lease, and the route: only the
 *          project's own address, never for viewers, a Firecrawl key needed,
 *          the budget reserved before the run exists, and a capture step that
 *          copies the screenshot into the bucket at once.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  allowedSiteUrl,
  newSiteCheckProgress,
  nextSiteCheckStep,
  readSiteCheckProgress,
  siteCheckFacts,
  siteCheckLeased,
  sitePages,
  SiteCheckStart,
} from '../../supabase/functions/_shared/ux-site-check.ts'

const P = '1a000000-0000-4000-8000-000000000000'

describe('the pages a check takes', () => {
  it('takes the address first, then same-origin pages once each, never sign-out, delete, APIs or files', () => {
    const pages = sitePages('https://app.example.com/', [
      'https://app.example.com/pricing',
      'https://app.example.com/pricing?utm_source=x',
      'https://app.example.com/settings?tab=billing',
      'https://other.example.com/x',
      'https://app.example.com/logout',
      'https://app.example.com/auth/callback?code=1',
      'https://app.example.com/account/delete',
      'https://app.example.com/api/health',
      'https://app.example.com/logo.png',
      '/about#team',
    ])
    expect(pages).toEqual(['https://app.example.com/', 'https://app.example.com/pricing', 'https://app.example.com/settings?tab=billing', 'https://app.example.com/about'])
  })

  it('stops at 25 pages', () => {
    const links = Array.from({ length: 40 }, (_, i) => `https://a.example/p${i}`)
    expect(sitePages('https://a.example/', links)).toHaveLength(25)
  })

  it("checks only the project's own address", () => {
    expect(allowedSiteUrl('https://www.app.example.com/x', ['https://app.example.com', null])).toBe(true)
    expect(allowedSiteUrl('https://evil.example', ['https://app.example.com'])).toBe(false)
    expect(allowedSiteUrl('https://app.example.com', [null, undefined])).toBe(false)
    expect(SiteCheckStart.safeParse({ url: 'ftp://x.example' }).success).toBe(false)
    expect(SiteCheckStart.parse({ url: 'https://x.example' }).viewport).toBe('phone')
  })
})

describe('the facts a scrape gives', () => {
  it('reads the title, headings, text and link labels, and marks what it cannot measure as not measured', () => {
    const f = siteCheckFacts(
      { url: 'https://app.example.com/pricing?tab=team', title: 'Pricing · Example', markdown: '# Plans\n\nPick one. [Start free](https://app.example.com/signup)\n\n## Team\n![logo](x.png)' },
      { width: 412, height: 915 },
    )
    expect(f).toMatchObject({ key: '/pricing?tab=team', path: '/pricing?tab=team', label: 'Plans', title: 'Pricing · Example', headings: ['Plans', 'Team'], controls: ['Start free'], settleMs: null, axe: null, viewport: { width: 412, height: 915 } })
    expect(f.text).toContain('Pick one. Start free')
    expect(f.text).not.toContain('logo')
  })
})

describe('the job', () => {
  const pages = ['https://a.example/', 'https://a.example/b', 'https://a.example/c', 'https://a.example/d']
  it('captures in batches of three, then scores, then groups, then is done', () => {
    const p = newSiteCheckProgress(pages, 'phone')
    expect(nextSiteCheckStep(p)).toEqual({ step: 'capture', pages: pages.slice(0, 3) })
    expect(nextSiteCheckStep({ ...p, captured: 3 })).toEqual({ step: 'capture', pages: pages.slice(3) })
    expect(nextSiteCheckStep({ ...p, captured: 4 }).step).toBe('score')
    // A page that failed to capture is not waited for.
    expect(nextSiteCheckStep({ ...p, captured: 4, scored: ['/', '/b', '/c'], failed: [{ page: 'https://a.example/d', why: 'x' }] }).step).toBe('group')
    expect(nextSiteCheckStep({ ...p, captured: 4, grouped: true }).step).toBe('done')
  })

  it('reads back only a site check, and honours a live lease', () => {
    expect(readSiteCheckProgress({ phase: 'x' })).toBeNull()
    const p = readSiteCheckProgress({ ...newSiteCheckProgress(pages, 'desktop'), leaseUntil: '2026-11-30T10:02:00Z' })!
    expect(siteCheckLeased(p, new Date('2026-11-30T10:01:00Z'))).toBe(true)
    expect(siteCheckLeased(p, new Date('2026-11-30T10:03:00Z'))).toBe(false)
  })
})

// ── The route ───────────────────────────────────────────────────────────────

const state = vi.hoisted(() => ({ db: null as unknown, role: 'admin' as string, firecrawl: true, links: [] as string[], scrape: null as null | { markdown: string; title?: string; screenshot?: string } }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => undefined }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimit: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/firecrawl.ts', () => ({
  resolveFirecrawl: async () => (state.firecrawl ? { key: 'k', source: 'env' } : null),
  firecrawlMapOwnSite: async () => state.links,
  firecrawlScreenshotOwnSite: async (_db: unknown, _p: string, url: string) => ({ url, markdown: state.scrape?.markdown ?? '# Home', title: state.scrape?.title, screenshot: state.scrape?.screenshot }),
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async () => ({ allowed: true, role: state.role }),
}))

let routes: typeof import('../../supabase/functions/api/routes/ux-site-check.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/ux-site-check.ts')
})

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } }
type Handler = (c: unknown) => Promise<unknown>

function setup(opts: { budgetFull?: boolean; runs?: Array<Record<string, unknown>> } = {}) {
  const uploads: string[] = []
  const db = makeFakeDb(
    {
      project_settings: [{ project_id: P, crawler_base_url: 'https://app.example.com', synthetic_monitor_target_url: null }],
      projects: [{ id: P, name: 'Shop' }],
      ux_runs: opts.runs ?? [],
      ux_surfaces: [],
    },
    { autoId: true, rpc: (fn) => (fn === 'reserve_llm_run_budget' ? [opts.budgetFull ? { ok: false, reservation_id: null, held_elsewhere_usd: 1 } : { ok: true, reservation_id: 'r', held_elsewhere_usd: 0 }] : fn === 'release_llm_run_reservation' ? 0 : null) },
  ) as FakeDb
  ;(db as unknown as Record<string, unknown>).storage = { from: () => ({ upload: async (path: string) => (uploads.push(path), { error: null }) }) }
  state.db = db
  const handlers = new Map<string, Handler>()
  const reg = (m: string) => (p: string, ...h: Handler[]) => handlers.set(`${m} ${p}`, h[h.length - 1]!)
  routes.registerUxSiteCheckRoutes({ get: reg('GET'), post: reg('POST'), request: async () => new Response(JSON.stringify({ ok: true, data: {} })) } as never)
  const call = async (key: string, b: unknown = {}, params: Record<string, string> = {}) => {
    const vars: Record<string, unknown> = { userId: 'u1' }
    const c = { req: { json: async () => b, param: (k: string) => ({ pid: P, ...params })[k], header: () => undefined, path: `/api-loop/v1/admin/projects/${P}/ux-site-check` }, get: (k: string) => vars[k], json: (x: unknown, status = 200) => ({ body: x, status }) }
    return (await handlers.get(key)!(c)) as Res
  }
  return { db, call, uploads }
}

beforeEach(() => {
  state.role = 'admin'
  state.firecrawl = true
  state.links = ['https://app.example.com/pricing']
  state.scrape = null
})

describe('POST …/ux-site-check', () => {
  it('opens a web run on the address the project set, with its pages, after reserving the budget', async () => {
    const { db, call } = setup()
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })
    expect(r.status).toBe(201)
    expect(r.body.data).toMatchObject({ pages: 2 })
    expect(db.tables.ux_runs![0]).toMatchObject({ kind: 'scorecard', platform: 'web', status: 'running', env_url: 'https://app.example.com/', current_progress: { kind: 'site_check', captured: 0, viewport: 'phone' } })
    expect(db.rpcCalls.some((c) => c.fn === 'reserve_llm_run_budget')).toBe(true)
  })

  it("refuses another site, a viewer, no Firecrawl key, and a full budget, without opening a run", async () => {
    const { db, call } = setup()
    expect((await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://evil.example/' })).body.error?.code).toBe('SITE_NOT_SET_UP')
    state.role = 'viewer'
    expect((await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })).status).toBe(403)
    state.role = 'admin'
    state.firecrawl = false
    expect((await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })).status).toBe(409)
    expect(db.tables.ux_runs).toHaveLength(0)
    state.firecrawl = true
    const full = setup({ budgetFull: true })
    expect((await full.call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })).status).toBe(402)
    expect(full.db.tables.ux_runs).toHaveLength(0)
  })
})

describe('POST …/ux-site-check/:runId/advance', () => {
  const run = (progress: unknown) => ({ id: 'run1', project_id: P, local_run_id: '20261130-100000-abcd', kind: 'scorecard', status: 'running', start_url: 'https://app.example.com/', started_at: '2026-11-30T10:00:00Z', updated_at: '2026-11-30T10:00:00Z', current_progress: progress })

  it('captures the next pages: the screenshot is copied into the bucket, the page row saved', async () => {
    state.scrape = { markdown: '# Home', screenshot: 'https://firecrawl.test/shot.png' }
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(new Uint8Array([0x89, 0x50]), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch
    try {
      const { db, call, uploads } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/', 'https://app.example.com/pricing'], 'phone'))] })
      const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
      expect(r.body.data).toMatchObject({ status: 'running', captured: 2, total: 2, step: 'score' })
      expect(uploads).toEqual([`${P}/run1/scorecard/root/settled.png`, `${P}/run1/scorecard/pricing/settled.png`])
      expect(db.tables.ux_surfaces!.map((s) => s.path)).toEqual(['/', '/pricing'])
      expect((db.tables.ux_runs![0]!.current_progress as { leaseUntil: unknown }).leaseUntil).toBeNull()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('records a page whose screenshot did not come back, instead of failing silently', async () => {
    state.scrape = { markdown: '# Home' }
    const { db, call } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/'], 'desktop'))] })
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
    expect((r.body.data?.failed as Array<{ why: string }>)[0]!.why).toMatch(/No screenshot/)
    expect(db.tables.ux_surfaces![0]).toMatchObject({ status: 'blocked' })
  })

  it("scores through the scorecard's own route, then groups and closes the run", async () => {
    const p = { ...newSiteCheckProgress(['https://app.example.com/'], 'phone'), captured: 1 }
    const { db, call } = setup({ runs: [run(p)] })
    db.tables.ux_surfaces!.push({ run_id: 'run1', path: '/', label: 'Home', facts: { key: '/' }, scorecard: null, note: null, thumbs: { scorecard: ['root/settled.png'] } })
    const scored = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
    expect(scored.body.data).toMatchObject({ status: 'running', scored: 1, step: 'group' })
    db.tables.ux_runs![0]!.updated_at = '2026-11-30T10:05:00Z'
    const closed = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
    expect(closed.body.data).toMatchObject({ status: 'done', step: 'done' })
  })

  it('waits while another call holds the job', async () => {
    const { call, uploads } = setup({ runs: [run({ ...newSiteCheckProgress(['https://app.example.com/'], 'phone'), leaseUntil: '2999-01-01T00:00:00Z' })] })
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
    expect(r.body.data).toMatchObject({ status: 'running', captured: 0 })
    expect(uploads).toHaveLength(0)
  })
})
