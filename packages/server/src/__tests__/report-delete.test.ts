/**
 * DELETE /v1/admin/reports/:id: an owner or admin deletes one report. Its files and model-call traces
 * go first, then the voice note, then the report (comments, fixes and history cascade). Anything that
 * cannot be deleted keeps the report, so a retry finds it all again.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = '5000000a-0000-4000-8000-000000000000'
const P = '1000000a-0000-4000-8000-000000000000'
const R = '2000000a-0000-4000-8000-000000000000'
const R2 = '2000000b-0000-4000-8000-000000000000'
let userId = 'admin'
let db: FakeDb
let removed: string[]
let failBucket: string | null
let traces: { ids: string[]; fail: boolean }

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/langfuse-delete.ts', () => ({
  deleteLangfuseTraces: async (ids: string[]) => {
    if (traces.fail) throw new Error('langfuse down')
    traces.ids.push(...ids)
    return { submitted: ids.length, status: 'submitted' }
  },
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', userId)
    c.set('authMethod', 'jwt')
    await next()
  },
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerReportDeleteRoute } = await import('../../supabase/functions/api/routes/report-delete.ts')
  app = new Hono()
  registerReportDeleteRoute(app as never)
}, 60_000)

beforeEach(() => {
  userId = 'admin'
  removed = []
  failBucket = null
  traces = { ids: [], fail: false }
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', slug: 'app', organization_id: ORG, owner_id: 'owner' }],
    organization_members: ['owner', 'admin', 'member', 'viewer'].map((role) => ({ organization_id: ORG, user_id: role, role, created_at: '2026-01-01' })),
    reports: [
      { id: R, project_id: P, screenshot_path: `storage://supabase/screenshots/${P}/a.png`, replay_path: `storage://supabase/screenshots/${P}/replays/a.json`, custom_metadata: { replayPath: `storage://supabase/screenshots/${P}/replays/a.json` }, voice_audio_path: `${P}/v.webm` },
      { id: R2, project_id: P, screenshot_path: `storage://supabase/screenshots/${P}/keep.png`, custom_metadata: {}, voice_audio_path: null },
    ],
    voice_intake_sessions: [
      { id: 'v1', project_id: P, report_id: R, audio_path: `${P}/v.webm` },
      { id: 'v2', project_id: P, report_id: R2, audio_path: null },
    ],
    llm_invocations: [
      { id: 'l1', project_id: P, report_id: R, langfuse_trace_id: 't1' },
      { id: 'l2', project_id: P, report_id: R2, langfuse_trace_id: 't2' },
    ],
  })
  ;(db as unknown as { storage: unknown }).storage = {
    from: (b: string) => ({
      remove: async (paths: string[]) => {
        if (b === failBucket) return { data: null, error: { message: 'storage down' } }
        expect(db.table('reports').map((r) => r.id)).toContain(R)
        removed.push(...paths.map((p) => `${b}/${p}`))
        return { data: paths, error: null }
      },
    }),
  }
})

const del = async (id = R, body: unknown = { confirm: true }) => {
  const res = await app.request(`/v1/admin/reports/${id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
const ids = (t: string) => db.table(t).map((r) => r.id)

describe('deleting one report', () => {
  it.each(['owner', 'admin'])('an %s deletes its files, traces, voice note and row, and nothing of another report', async (role) => {
    userId = role
    expect((await del()).status).toBe(200)
    expect(removed.sort()).toEqual([`screenshots/${P}/a.png`, `screenshots/${P}/replays/a.json`, `voice-intake/${P}/v.webm`])
    expect(traces.ids).toEqual(['t1'])
    expect(ids('reports')).toEqual([R2])
    expect(ids('voice_intake_sessions')).toEqual(['v2'])
    expect(db.table('audit_logs').map((a) => a.action)).toEqual(['report.deleted'])
  })

  it.each([['member', 403], ['viewer', 403], ['stranger', 404]])('a %s gets %i and nothing is deleted', async (role, status) => {
    userId = role as string
    expect((await del()).status).toBe(status)
    expect(removed).toEqual([])
    expect(ids('reports')).toEqual([R, R2])
    expect(db.table('audit_logs')).toHaveLength(0)
  })

  it('needs confirm: true', async () => {
    expect((await del(R, {})).status).toBe(400)
    expect(ids('reports')).toContain(R)
  })

  it('an unknown report is a 404', async () => {
    expect((await del('2000000c-0000-4000-8000-000000000000')).status).toBe(404)
  })

  it.each(['screenshots', 'voice-intake'])('keeps the report when a file in %s cannot be deleted, and a retry finishes', async (bucket) => {
    failBucket = bucket
    const res = await del()
    expect(res.status).toBe(503)
    expect(res.text).toContain('FILE_REMOVAL_FAILED')
    expect(ids('reports')).toContain(R)
    expect(ids('voice_intake_sessions')).toContain('v1')
    failBucket = null
    expect((await del()).status).toBe(200)
  })

  it('keeps the report when its model-call traces cannot be deleted', async () => {
    traces.fail = true
    expect((await del()).status).toBe(503)
    expect(ids('reports')).toContain(R)
  })

  it('is refused while an agent is fixing it', async () => {
    db.table('fix_dispatch_jobs').push({ id: 'j', project_id: P, report_id: R, status: 'running', dispatch_metadata: {} })
    const res = await del()
    expect(res.status).toBe(409)
    expect(res.text).toContain('FIX_IN_PROGRESS')
    expect(removed).toEqual([])
  })

  // Legal review L1 with sec-fix: a hold keeps every report, and nothing is audited as deleted.
  it('an app on legal hold keeps the report, and no file or row goes', async () => {
    db.table('project_retention_policies').push({ project_id: P, legal_hold: true })
    const res = await del()
    expect(res.status).toBe(409)
    expect(res.text).toContain('LEGAL_HOLD')
    expect(removed).toEqual([])
    expect(ids('reports')).toEqual([R, R2])
    expect(db.table('audit_logs')).toHaveLength(0)
  })

  // MB-104: a hold that cannot be read still keeps everything, but is not called a hold.
  it('a hold that cannot be read keeps the report, and says the check failed', async () => {
    Object.assign(db.options, { failRead: (t: string) => (t === 'project_retention_policies' ? 'db down' : null) })
    const res = await del()
    expect(res.status).toBe(503)
    expect(res.text).toContain('LEGAL_HOLD_UNREADABLE')
    expect(res.text).toContain("couldn't check for a legal hold")
    expect(res.text).not.toContain('is on legal hold')
    expect(removed).toEqual([])
    expect(ids('reports')).toEqual([R, R2])
    expect(db.table('audit_logs')).toHaveLength(0)
  })
})
