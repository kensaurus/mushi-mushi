/**
 * FILE: src/__tests__/skill-paused-steps.test.ts
 * PURPOSE: A run stores its skills' text when it starts. When a skill is
 *          paused after that, the steps that still need it are not given and
 *          say why; finished steps stay readable. The packet comes from the
 *          real start route, the reads and check-ins from the real routes.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const APP = '11111111-1111-4111-8111-111111111111'
let db: FakeDb
const sent = vi.hoisted(() => [] as Array<{ skillSlug: string; contextPacket: string }>)

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const log = { info() {}, warn() {}, error() {}, debug() {}, child: () => log }
  return { log }
})
vi.mock('../../supabase/functions/api/middleware/auth.ts', () => ({
  requireAuthOrApiKey: async (c: { set(k: string, v: string): void }, next: () => Promise<void>) => {
    c.set('userId', 'u')
    c.set('authMethod', 'jwt')
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/project-access.ts', () => ({ accessibleProjectIds: async () => [APP] }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimit: async () => ({ allowed: true }), logTenantContext() {}, tenantContextFromHono: () => ({}) }))
vi.mock('../../supabase/functions/_shared/rag.ts', () => ({ getRelevantCode: async () => [] }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({
  dispatchPluginEvent: async (_db: unknown, _p: string, _e: string, data: { skillSlug: string; contextPacket: string }) => { sent.push(data) },
}))
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', () => ({ stopCursorAgentLatestRun: async () => 'stopped' }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({ assertCallerProjectScope: () => null, assertTargetProjectAccess: async () => ({ ok: true }) }))

;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
const { registerSkillsRoutes } = await import('../../supabase/functions/api/routes/skills.ts')
const app = new Hono()
registerSkillsRoutes(app as never)

const BODY = { flow: 'FLOW TEXT', build: 'BUILD TEXT\n\n### Ship (`ship`)\n\nBUILD TAIL', ship: 'SHIP TEXT' }
const skill = (slug: keyof typeof BODY, chain_slugs: string[] = []) => ({ id: slug, source_id: 's', slug, category: 'workflow', title: slug[0]!.toUpperCase() + slug.slice(1), description: 'd', body_md: BODY[slug], chain_slugs, is_active: true, updated_at: '2026-12-01' })
const row = (slug: string) => db.tables.agent_skills.find((s) => s.id === slug)!

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`/v1/admin/skills${path}`, { method, headers: { 'content-type': 'application/json', 'x-mushi-project-id': APP }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: (await res.json()) as { data: Record<string, unknown> & Array<Record<string, unknown>> } }
}
const start = async (mode = 'handoff') => String((await call('POST', '/pipelines', { project_id: APP, root_skill_slug: 'flow', mode })).json.data.id)
const packet = async (run: string) => String((await call('GET', `/pipelines/${run}`)).json.data.context_packet)
const checkin = (run: string, step: number, more: Record<string, unknown> = {}) => call('POST', `/pipelines/${run}/steps/${step}/checkin`, { status: 'passed', ...more })
const step = (i: number) => db.tables.skill_pipeline_step_runs.find((s) => s.step_index === i)!

beforeEach(() => {
  sent.length = 0
  db = makeFakeDb({
    projects: [{ id: APP, name: 'app', organization_id: 'a' }],
    skill_sources: [{ id: 's', project_id: APP, repo_slug: 'acme/skills', ref: 'main', enabled: true, last_synced_at: null }],
    agent_skills: [skill('flow', ['build', 'ship']), skill('build'), skill('ship')],
    skill_pipeline_runs: [],
    skill_pipeline_step_runs: [],
    reports: [],
  }, { autoId: true })
})

describe('the pull request a check-in names', () => {
  it.each(['javascript:alert(1)', 'http://github.com/a/b/pull/1', 'a/b#1', { url: 'https://github.com' }])('refuses %s and changes nothing', async (pr_url) => {
    const run = await start()
    const before = { ...step(0) }
    expect((await checkin(run, 0, { pr_url })).status).toBe(400)
    expect(step(0)).toEqual(before)
  })

  it('keeps an https address', async () => {
    const run = await start()
    expect((await checkin(run, 0, { pr_url: 'https://github.com/a/b/pull/1' })).status).toBe(200)
    expect(step(0).pr_url).toBe('https://github.com/a/b/pull/1')
  })
})

describe('a skill paused after the run started', () => {
  it('is not given, says why in one sentence, and leaves the other steps as they were', async () => {
    const run = await start()
    expect(await packet(run)).toContain('BUILD TEXT')
    row('build').is_active = false
    const text = await packet(run)
    expect(text).not.toMatch(/BUILD TEXT|BUILD TAIL/)
    expect(text).toContain('Step 2 (`build`) is not given because its skill is paused or was removed; the Agent skills page in the console says why.')
    expect(text).toContain('FLOW TEXT')
    expect(text).toContain('SHIP TEXT')
    expect(text).toContain('## Execution Checklist')
  })

  it('is left out of the run list too, which the console copies from', async () => {
    const run = await start()
    db.tables.skill_pipeline_runs[0]!.skill_pipeline_step_runs = db.tables.skill_pipeline_step_runs.filter((s) => s.run_id === run)
    row('build').is_active = false
    const list = (await call('GET', `/pipelines?project_id=${APP}`)).json.data
    expect(String(list[0]!.context_packet)).not.toMatch(/BUILD TEXT|BUILD TAIL/)
    expect(String(list[0]!.context_packet)).toContain('SHIP TEXT')
  })

  it('stays readable when its step is already done', async () => {
    const run = await start()
    await checkin(run, 0)
    await checkin(run, 1)
    row('build').is_active = false
    expect(await packet(run)).toContain('BUILD TEXT')
  })

  it('is cut whole when the catalog has another text by now', async () => {
    const run = await start()
    Object.assign(row('build'), { is_active: false, body_md: 'NEWER TEXT' })
    const text = await packet(run)
    expect(text).not.toMatch(/BUILD TEXT|BUILD TAIL/)
    expect(text).toContain('SHIP TEXT')
  })

  it('is not given either when another source has an active skill of the same name', async () => {
    const run = await start()
    db.tables.agent_skills.push({ ...row('build'), id: 'build-2', body_md: 'OTHER BUILD' })
    row('build').is_active = false
    expect(await packet(run)).not.toContain('BUILD TEXT')
  })

  it('changes nothing for a skill that was only updated', async () => {
    const run = await start()
    const before = await packet(run)
    row('build').body_md = 'NEWER TEXT'
    expect(await packet(run)).toBe(before)
  })
})

describe('a cloud run', () => {
  it('does not start a step whose skill is paused, and says so on the step', async () => {
    const run = await start('cloud')
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    row('build').is_active = false
    await checkin(run, 0)
    await vi.waitFor(() => expect(step(1).status).toBe('failed'))
    expect(step(1).notes).toContain('Step 2 (`build`) is not given because its skill is paused')
    expect(db.tables.skill_pipeline_runs[0]!.status).toBe('failed')
    expect(sent).toHaveLength(1)
  })

  it('starts the next step without the text of a later paused skill', async () => {
    const run = await start('cloud')
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    row('ship').is_active = false
    await checkin(run, 0)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]!.skillSlug).toBe('build')
    expect(sent[1]!.contextPacket).toContain('BUILD TEXT')
    expect(sent[1]!.contextPacket).not.toContain('SHIP TEXT')
  })
})
