/**
 * FILE: skill-shared-sources.test.ts
 * PURPOSE: GET /v1/admin/skills/sources?include=shared (issue #1399), against
 *          the real skills route module and _shared/skill-source-view.ts.
 *
 * The skill catalog is shared by every app, but its one source belongs to one
 * app. Another app of the SAME team sees the repo, commit, version, owner app
 * and sync buttons; an app of ANOTHER team sees only counts, version and last
 * sync — no id, repo, branch, commit, owner or error text, which would name a
 * private repo. Without `include=shared` the list stays the app's own sources
 * (`mushi skills sync` syncs every id it lists).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { maySeeSharedRepo, shapeSharedSource } from '../../supabase/functions/_shared/skill-source-view.ts'

const ORG_A = '0a000000-0000-4000-8000-00000000000a'
const ORG_B = '0b000000-0000-4000-8000-00000000000b'
const OWNER_APP = '1000000d-0000-4000-8000-000000000001' // owns the source (org A)
const SIBLING_APP = '1000000d-0000-4000-8000-000000000002' // same team (org A)
const FOREIGN_APP = '1000000d-0000-4000-8000-000000000003' // another team (org B)
const SRC = '3000000d-0000-4000-8000-000000000001'
const SHA = 'd2199b6313f14f1d1e9be807af546df47b89871b'
const USER = '2000000d-0000-4000-8000-000000000000'

let db: FakeDb
let accessible: string[] = []
/** Apps the caller may change; null = every app they can open. */
let writable: string[] | null = null

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/api/middleware/auth.ts', () => ({
  requireAuthOrApiKey: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  },
}))
vi.mock('../../supabase/functions/api/middleware/project.ts', () => ({
  checkProjectAccessIfNamed: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/project-access.ts', () => ({
  accessibleProjectIds: async () => accessible,
  writableApps: async (_db: unknown, _user: string, ids: string[]) => ids.filter((id) => (writable ?? accessible).includes(id)),
}))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({
  claimTenantRateLimit: async () => ({ allowed: true }),
  logTenantContext: () => {},
  tenantContextFromHono: () => ({}),
}))
vi.mock('../../supabase/functions/_shared/rag.ts', () => ({ getRelevantCode: async () => [] }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', () => ({ stopCursorAgentLatestRun: async () => 'stopped' }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  assertCallerProjectScope: () => null,
  assertTargetProjectAccess: async () => ({ ok: true }),
}))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => 'http://fake' } }
  const { registerSkillsRoutes } = await import('../../supabase/functions/api/routes/skills.ts')
  app = new Hono()
  registerSkillsRoutes(app as never)
})

function skill(slug: string, category: string, chain: string[] = []): Row {
  return { id: `s-${slug}`, source_id: SRC, slug, category, chain_slugs: chain, is_active: true, updated_at: '2026-12-06T00:00:00Z' }
}

beforeEach(() => {
  accessible = []
  writable = null
  db = makeFakeDb(
    {
      projects: [
        { id: OWNER_APP, name: 'glot.it', organization_id: ORG_A },
        { id: SIBLING_APP, name: 'mushi-mushi', organization_id: ORG_A },
        { id: FOREIGN_APP, name: 'someone-else', organization_id: ORG_B },
      ],
      skill_sources: [
        {
          id: SRC,
          project_id: OWNER_APP,
          repo_slug: 'kensaurus/skills',
          ref: 'main',
          enabled: true,
          last_synced_at: '2026-12-06T01:16:38Z',
          last_synced_count: 4,
          last_sync_error: 'GitHub blob fetch failed kensaurus/skills@d2199b63: 500',
          last_synced_sha: SHA,
          last_synced_version: '2.10.0',
          last_sync_stats: { total: 4, synced: 3, unchanged: 0, skipped: 0, failed: 1, note: 'kensaurus/skills' },
          created_at: '2026-10-01T00:00:00Z',
        },
      ],
      agent_skills: [
        skill('workflow-fix-and-ship', 'workflow', ['debug-error']),
        skill('debug-error', 'debug'),
        skill('kenji', 'core'),
        { ...skill('retired-one', 'other'), is_active: false },
      ],
    },
    { autoId: true },
  )
})

async function list(projectId: string, include = true) {
  const q = include ? '&include=shared' : ''
  const res = await app.request(`/v1/admin/skills/sources?project_id=${projectId}${q}`, {
    headers: { 'x-mushi-project-id': projectId },
  })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data: Array<Record<string, unknown>> } }
}

describe('GET /sources?include=shared', () => {
  it('shows the same team the repo, commit, version, owner app and counts', async () => {
    accessible = [OWNER_APP, SIBLING_APP]
    const { status, json } = await list(SIBLING_APP)
    expect(status).toBe(200)
    expect(json.data).toHaveLength(1)
    const src = json.data[0]
    expect(src).toMatchObject({
      shared: true,
      visibility: 'detailed',
      id: SRC,
      repo_slug: 'kensaurus/skills',
      ref: 'main',
      last_synced_sha: SHA,
      last_synced_sha_short: 'd2199b6',
      last_synced_version: '2.10.0',
      owner_project_id: OWNER_APP,
      owner_project_name: 'glot.it',
      catalog_count: 3,
      families_count: 3,
      chains_count: 1,
      can_sync: true,
      has_sync_error: true,
    })
    expect(src.last_sync_error).toContain('kensaurus/skills')
    // Only counts from the stats column, never its free text.
    expect(src.last_sync_stats).toEqual({ total: 4, synced: 3, unchanged: 0, skipped: 0, failed: 1 })
  })

  it('shows a same-team member who cannot open the owner app the repo, but no sync buttons', async () => {
    accessible = [SIBLING_APP]
    const { json } = await list(SIBLING_APP)
    expect(json.data[0]).toMatchObject({ visibility: 'detailed', repo_slug: 'kensaurus/skills', can_sync: false })
  })

  it('shows a viewer of the owner app its repo, but no sync buttons', async () => {
    accessible = [OWNER_APP, SIBLING_APP]
    writable = [SIBLING_APP]
    const { json } = await list(SIBLING_APP)
    expect(json.data[0]).toMatchObject({ visibility: 'detailed', repo_slug: 'kensaurus/skills', can_sync: false })
  })

  it('shows another team only aggregate facts, nothing that names the repo', async () => {
    accessible = [FOREIGN_APP]
    const { status, json } = await list(FOREIGN_APP)
    expect(status).toBe(200)
    expect(json.data).toHaveLength(1)
    const src = json.data[0]
    expect(src).toEqual({
      shared: true,
      visibility: 'aggregate',
      enabled: true,
      catalog_count: 3,
      families_count: 3,
      chains_count: 1,
      last_synced_version: '2.10.0',
      last_synced_at: '2026-12-06T01:16:38Z',
      last_sync_stats: { total: 4, synced: 3, unchanged: 0, skipped: 0, failed: 1 },
      has_sync_error: true,
    })
    const text = JSON.stringify(json)
    for (const leak of ['kensaurus', SHA, SHA.slice(0, 7), SRC, OWNER_APP, 'glot.it']) {
      expect(text).not.toContain(leak)
    }
  })

  it('lists the owner app its source once, as its own', async () => {
    accessible = [OWNER_APP]
    const { json } = await list(OWNER_APP)
    expect(json.data).toHaveLength(1)
    expect(json.data[0]).toMatchObject({ id: SRC, shared: false, catalog_count: 3, last_synced_version: '2.10.0' })
  })

  it('without include=shared returns only the app’s own sources', async () => {
    accessible = [OWNER_APP, SIBLING_APP]
    const { json } = await list(SIBLING_APP, false)
    expect(json.data).toEqual([])
  })

  it('leaves out a shared source with no active skills', async () => {
    accessible = [SIBLING_APP]
    db = makeFakeDb(
      {
        projects: [
          { id: OWNER_APP, name: 'glot.it', organization_id: ORG_A },
          { id: SIBLING_APP, name: 'mushi-mushi', organization_id: ORG_A },
        ],
        skill_sources: [{ id: SRC, project_id: OWNER_APP, repo_slug: 'kensaurus/skills', ref: 'main', enabled: true, created_at: 'x' }],
        agent_skills: [],
      },
      { autoId: true },
    )
    const { json } = await list(SIBLING_APP)
    expect(json.data).toEqual([])
  })
})

describe('skill-source-view rule', () => {
  const viewer = (org: string | null, ids: string[], changes = ids) => ({ currentOrgId: org, accessibleProjectIds: new Set(ids), writableProjectIds: new Set(changes) })

  it('needs the same organization or access to the owner app', () => {
    expect(maySeeSharedRepo(viewer(ORG_A, []), OWNER_APP, { organization_id: ORG_A, name: null })).toBe(true)
    expect(maySeeSharedRepo(viewer(ORG_B, []), OWNER_APP, { organization_id: ORG_A, name: null })).toBe(false)
    expect(maySeeSharedRepo(viewer(ORG_B, [OWNER_APP]), OWNER_APP, { organization_id: ORG_A, name: null })).toBe(true)
    // No organization on either side is never a match.
    expect(maySeeSharedRepo(viewer(null, []), OWNER_APP, { organization_id: null, name: null })).toBe(false)
  })

  it('offers sync only to someone who may change the owner app', () => {
    const row = { id: SRC, project_id: OWNER_APP, repo_slug: 'a/b', ref: 'main', enabled: true, last_synced_at: null, last_synced_count: null, last_sync_error: null }
    const facts = { catalog_count: 1, families_count: 1, chains_count: 0 }
    expect(shapeSharedSource(row, facts, viewer(ORG_A, []), { organization_id: ORG_A, name: 'x' }).can_sync).toBe(false)
    expect(shapeSharedSource(row, facts, viewer(ORG_A, [OWNER_APP], []), { organization_id: ORG_A, name: 'x' }).can_sync).toBe(false)
    expect(shapeSharedSource(row, facts, viewer(ORG_A, [OWNER_APP]), { organization_id: ORG_A, name: 'x' }).can_sync).toBe(true)
  })
})
