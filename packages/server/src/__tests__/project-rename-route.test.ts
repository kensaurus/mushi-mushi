/**
 * PATCH /v1/admin/projects/:id (ADR 0126): a person renames a project or
 * switches "Follow the store name". Owner/admin only; one write path
 * (_shared/project-naming.ts) with one `settings.updated` audit row; the
 * body is validated before anything is read; a failed membership read is a
 * 500, not a 403. The projects list carries the store-name fields.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = '5000000a-0000-4000-8000-000000000000'
const P = '1000000a-0000-4000-8000-000000000000'
let userId = 'admin'
let db: FakeDb
let failing: string | null = null

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', userId)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerProjectsCrudRoutes } = await import('../../supabase/functions/api/routes/projects-crud.ts')
  app = new Hono()
  registerProjectsCrudRoutes(app as never)
})

beforeEach(() => {
  failing = null
  userId = 'admin'
  db = makeFakeDb(
    {
      projects: [{
        id: P,
        name: 'help her take photo',
        slug: 'help-her-take-photo',
        organization_id: ORG,
        owner_id: 'owner',
        name_follows_store: false,
        store_names: {
          app_store: { id: '222222', storefront: 'us', title: 'help her take photo' },
          google_play: { id: 'com.hhtp.app', title: 'Cheezu – Disposable Camera' },
        },
      }],
      organization_members: [
        { organization_id: ORG, user_id: 'member', role: 'member', created_at: '2026-01-01' },
        { organization_id: ORG, user_id: 'admin', role: 'admin', created_at: '2026-01-01' },
      ],
      audit_logs: [],
    },
    { failRead: (t) => (t === failing ? 'connection reset' : null) },
  )
})

async function patch(body: unknown) {
  const res = await app.request(`/v1/admin/projects/${P}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data?: { project: Record<string, unknown> }; error?: { code: string } } }
}

describe('PATCH /v1/admin/projects/:id', () => {
  it('renames, keeps the slug, and writes one settings.updated row with the previous name', async () => {
    const res = await patch({ name: '  Cheezu  ' })
    expect(res.status).toBe(200)
    // The fake DB returns the whole row; the route selects id, name, slug, name_follows_store.
    expect(res.json.data?.project).toMatchObject({ id: P, name: 'Cheezu', slug: 'help-her-take-photo', name_follows_store: false })
    const audits = db.table('audit_logs')
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      project_id: P,
      actor_id: 'admin',
      action: 'settings.updated',
      resource_type: 'project',
      resource_id: P,
      metadata: { previousName: 'help her take photo', name: 'Cheezu' },
    })
  })

  it('switches following the store name on, audited, without renaming', async () => {
    const res = await patch({ nameFollowsStore: true })
    expect(res.status).toBe(200)
    expect(res.json.data?.project).toMatchObject({ name: 'help her take photo', name_follows_store: true })
    expect(db.table('audit_logs')[0]).toMatchObject({ metadata: { previousNameFollowsStore: false, nameFollowsStore: true } })
    expect(db.table('audit_logs')[0]!.metadata).not.toHaveProperty('name')
  })

  it('takes both in one request', async () => {
    const res = await patch({ name: 'Cheezu', nameFollowsStore: true })
    expect(res.json.data?.project).toMatchObject({ name: 'Cheezu', name_follows_store: true })
    expect(db.table('audit_logs')).toHaveLength(1)
  })

  it('refuses an empty body, a bad name and a non-boolean switch before reading anything', async () => {
    for (const body of [{}, { name: '' }, { name: 'x'.repeat(121) }, { name: 5 }, { nameFollowsStore: 'yes' }, { nameFollowsStore: null }]) {
      const res = await patch(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    expect(db.table('audit_logs')).toHaveLength(0)
    expect(db.table('projects')[0]!.name).toBe('help her take photo')
  })

  it('a member gets 403 and nothing changes', async () => {
    userId = 'member'
    expect((await patch({ nameFollowsStore: true })).status).toBe(403)
    expect(db.table('projects')[0]!.name_follows_store).toBe(false)
  })

  it('a failed membership read is a 500, not a 403', async () => {
    failing = 'organization_members'
    expect((await patch({ name: 'Cheezu' })).status).toBe(500)
  })
})

describe('GET /v1/admin/projects store-name fields', () => {
  it('lists the store titles, the short names that differ, and the switch', async () => {
    const res = await app.request('/v1/admin/projects')
    const json = (await res.json()) as { data: { projects: Array<Record<string, unknown>> } }
    expect(res.status).toBe(200)
    expect(json.data.projects[0]).toMatchObject({
      store_names: { app_store: 'help her take photo', google_play: 'Cheezu – Disposable Camera' },
      store_name_suggestions: ['Cheezu'],
      name_follows_store: false,
    })
  })
})
