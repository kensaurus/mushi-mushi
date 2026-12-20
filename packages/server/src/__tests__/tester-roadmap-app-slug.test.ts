/**
 * FILE: packages/server/src/__tests__/tester-roadmap-app-slug.test.ts
 * PURPOSE: The testers site's /roadmap lists every public marketplace app and
 *          links each to /roadmap/?app=<app slug> (F2, 2026-12-04). An app's
 *          slug need not match its project's (live: app "demo-app" belongs to
 *          project "glot-it"), so the public roadmap and its vote route
 *          resolve a public app's slug to its project. Only a published app
 *          opens a roadmap: a project's own slug, a paused or private app
 *          and an unknown slug all get the same 404, read or vote.
 */
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'user-1')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})

const P_SHOP = '10000000-0000-4000-8000-000000000001'
const P_HIDDEN = '10000000-0000-4000-8000-000000000002'
const T_SHOP = '20000000-0000-4000-8000-000000000001'

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerTesterMarketplaceRoutes } = await import('../../supabase/functions/api/routes/tester-marketplace.ts')
  app = new Hono()
  registerTesterMarketplaceRoutes(app as never)
})

beforeEach(() => {
  db = makeFakeDb({
    projects: [
      { id: P_SHOP, name: 'Shop', slug: 'shop-project' },
      { id: P_HIDDEN, name: 'Hidden', slug: 'hidden-project' },
    ],
    published_apps: [
      { id: 'a1', project_id: P_SHOP, slug: 'shop-app', name: 'Shop app', visibility: 'public' },
      { id: 'a2', project_id: P_HIDDEN, slug: 'paused-app', name: 'Paused app', visibility: 'paused' },
    ],
    feature_requests_with_stats: [
      { id: T_SHOP, project_id: P_SHOP, subject: 'Dark mode', body: null, status: 'open', vote_count: 2, comment_count: 0, created_at: '2026-12-01T00:00:00Z', shipped_at: null, shipped_note: null },
    ],
    feature_request_reporter_votes: [],
    support_tickets: [{ id: T_SHOP, project_id: P_SHOP, category: 'feature' }],
  })
})

describe('public roadmap by marketplace app slug (F2)', () => {
  it("a public app's slug opens its project's roadmap", async () => {
    const res = await app.request('/v1/public/roadmap/shop-app')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { project: { name: string; slug: string }; tickets: Array<{ id: string; vote_count: number }> }
    expect(body.project).toEqual({ id: P_SHOP, name: 'Shop app', slug: 'shop-app' })
    expect(body.tickets.map((t) => [t.id, t.vote_count])).toEqual([[T_SHOP, 2]])
  })

  it("a project's own slug opens no roadmap, published app or not, and says no more than an unknown slug", async () => {
    const unknown = await app.request('/v1/public/roadmap/nope')
    expect(unknown.status).toBe(404)
    const unknownBody = await unknown.text()
    for (const slug of ['shop-project', 'hidden-project']) {
      const res = await app.request(`/v1/public/roadmap/${slug}`)
      expect(res.status, slug).toBe(404)
      const text = await res.text()
      expect(text, slug).toBe(unknownBody)
      expect(text).not.toContain('Dark mode')
    }
  })

  it('a paused app and an unknown slug name no roadmap', async () => {
    expect((await app.request('/v1/public/roadmap/paused-app')).status).toBe(404)
    expect((await app.request('/v1/public/roadmap/nope')).status).toBe(404)
  })

  it("a vote by the app's slug lands on its project's ticket", async () => {
    const res = await app.request(`/v1/public/roadmap/shop-app/${T_SHOP}/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId: 'visitor-1' }),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ voted: true })
    expect(db.table('feature_request_reporter_votes')).toEqual([
      expect.objectContaining({ request_id: T_SHOP, project_id: P_SHOP }),
    ])
  })

  it("a project's own slug cannot vote, published app or not", async () => {
    for (const slug of ['shop-project', 'hidden-project']) {
      const res = await app.request(`/v1/public/roadmap/${slug}/${T_SHOP}/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visitorId: 'visitor-1' }),
      })
      expect(res.status, slug).toBe(404)
    }
    expect(db.table('feature_request_reporter_votes')).toHaveLength(0)
  })

  it("a paused app's slug cannot vote", async () => {
    const res = await app.request(`/v1/public/roadmap/paused-app/${T_SHOP}/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId: 'visitor-1' }),
    })
    expect(res.status).toBe(404)
    expect(db.table('feature_request_reporter_votes')).toHaveLength(0)
  })
})
