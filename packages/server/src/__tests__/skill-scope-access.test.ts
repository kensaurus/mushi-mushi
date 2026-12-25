/**
 * FILE: src/__tests__/skill-scope-access.test.ts
 * PURPOSE: The app whose skills a request reads is the app its access was
 *          checked for, with the real project middleware (ADR 0154).
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const MINE = '11111111-1111-4111-8111-111111111111'
const THEIRS = '22222222-2222-4222-8222-222222222222'
let db: FakeDb
let caller: Record<string, string> = {}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const log = { info() {}, warn() {}, error() {}, debug() {}, child: () => log }
  return { log }
})
vi.mock('../../supabase/functions/api/middleware/auth.ts', () => ({
  requireAuthOrApiKey: async (c: { set(k: string, v: string): void }, next: () => Promise<void>) => {
    for (const [k, v] of Object.entries(caller)) c.set(k, v)
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/project-access.ts', () => ({ accessibleProjectIds: async () => [MINE] }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimit: async () => ({ allowed: true }), logTenantContext() {}, tenantContextFromHono: () => ({}) }))
vi.mock('../../supabase/functions/_shared/rag.ts', () => ({ getRelevantCode: async () => [] }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', () => ({ stopCursorAgentLatestRun: async () => 'stopped' }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({ assertCallerProjectScope: () => null, assertTargetProjectAccess: async () => ({ ok: true }), enumerateAccessibleProjectIds: async () => [MINE] }))

;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
const { registerSkillsRoutes } = await import('../../supabase/functions/api/routes/skills.ts')
const app = new Hono()
registerSkillsRoutes(app as never)

beforeEach(() => {
  const source = (id: string, project_id: string) => ({ id, project_id, repo_slug: `${id}/skills`, ref: 'main', enabled: true, last_synced_at: null })
  const skill = (source_id: string, slug: string) => ({ id: `${source_id}-${slug}`, source_id, slug, category: 'other', title: slug, description: 'd', body_md: 'b', chain_slugs: [], is_active: true, updated_at: '2026-12-01' })
  db = makeFakeDb({
    projects: [{ id: MINE, name: 'mine', organization_id: 'a' }, { id: THEIRS, name: 'theirs', organization_id: 'b' }],
    skill_sources: [source('s-mine', MINE), source('s-theirs', THEIRS)],
    agent_skills: [skill('s-mine', 'my-skill'), skill('s-theirs', 'their-skill')],
    skill_pipeline_runs: [],
  })
})

const callers = [
  ['a signed-in person', { userId: 'u', authMethod: 'jwt' }],
  ['a key of one app', { userId: 'u', authMethod: 'apiKey', projectId: MINE }],
] as const

describe.each(callers)('%s', (_name, who) => {
  const get = (path: string, header?: string) => {
    caller = { ...who }
    return app.request(`/v1/admin/skills${path}`, { headers: header ? { 'x-mushi-project-id': header } : {} })
  }

  it.each([
    ['the query', `?project_id=${THEIRS}`, undefined],
    ['the header', '', THEIRS],
    ['the query, with an own app in the header', `?project_id=${THEIRS}`, MINE],
  ])('is refused when another team is named in %s', async (_how, query, header) => {
    for (const path of ['', '/their-skill', '/stats']) expect((await get(`${path}${query}`, header)).status).toBe(403)
  })

  it('reads its own skills, also when only the header names another team', async () => {
    for (const [query, header] of [['', undefined], [`?project_id=${MINE}`, undefined], [`?project_id=${MINE}`, THEIRS]] as const) {
      const body = (await (await get(query, header)).json()) as { data: Array<{ slug: string }> }
      expect(body.data.map((s) => s.slug)).toEqual(['my-skill'])
      expect((await get(`/their-skill${query}`, header)).status).toBe(404)
      expect((await get(`/my-skill${query}`, header)).status).toBe(200)
    }
  })
})
