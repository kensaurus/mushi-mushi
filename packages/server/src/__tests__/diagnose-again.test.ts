/**
 * J3 (user-walk 2026-12-06): a report diagnosed on a small code index offers "Diagnose again" once
 * the index has grown by half; the report page returns `diagnose_again`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { DIAGNOSE_AGAIN_GROWTH, diagnoseAgainOffer, readIndexedFiles } from '../../supabase/functions/_shared/diagnose-again.ts'

const P = '1000000e-0000-4000-8000-000000000001'
const R = '2000000e-0000-4000-8000-000000000001'
const OLD = '2000000e-0000-4000-8000-000000000002'
const USER = '3000000e-0000-4000-8000-000000000001'

let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'apiKey')
    c.set('projectId', P)
    c.set('isOrgScopedKey', false)
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))

describe('diagnoseAgainOffer', () => {
  it('offers once the index grew by half since the diagnosis', () => {
    expect(DIAGNOSE_AGAIN_GROWTH).toBe(0.5)
    expect(diagnoseAgainOffer({ code_context: { indexedFiles: 41 } }, 154)).toEqual({ offer: true, indexedAtDiagnosis: 41, indexedNow: 154 })
    expect(diagnoseAgainOffer({ code_context: { indexedFiles: 100 } }, 149)?.offer).toBe(false)
    expect(diagnoseAgainOffer({ code_context: { indexedFiles: 100 } }, 150)?.offer).toBe(true)
    // No index at diagnosis: any index since is worth a new diagnosis.
    expect(diagnoseAgainOffer({ code_context: { indexedFiles: 0 } }, 3)?.offer).toBe(true)
  })

  it('says nothing when either count is unknown (a report diagnosed before the count was kept)', () => {
    expect(diagnoseAgainOffer({ code_context: { fileCount: 5 } }, 154)).toBeNull()
    expect(diagnoseAgainOffer(null, 154)).toBeNull()
    expect(diagnoseAgainOffer({ code_context: { indexedFiles: 41 } }, null)).toBeNull()
  })

  it('reads the primary repository count, null when unknown', async () => {
    const fake = makeFakeDb({ project_repos: [{ project_id: P, is_primary: true, index_files_indexed: 154 }] })
    expect(await readIndexedFiles(fake as never, P)).toBe(154)
    expect(await readIndexedFiles(makeFakeDb({ project_repos: [] }) as never, P)).toBeNull()
  })
})

describe('GET /v1/admin/reports/:id diagnose_again', () => {
  let app: Hono
  beforeAll(async () => {
    ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = {
      env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : undefined) },
    }
    const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
    app = new Hono()
    registerReportsRoutes(app as never)
  })
  beforeEach(() => {
    const report = (id: string, stage2: unknown) => ({ id, project_id: P, source: 'widget', lane: 'bug', status: 'classified', description: 'retry message', created_at: '2026-12-06T00:00:00Z', stage2_analysis: stage2 })
    db = makeFakeDb({
      projects: [{ id: P, name: 'App', owner_id: USER }],
      project_repos: [{ project_id: P, is_primary: true, repo_url: 'https://github.com/example/app', index_files_indexed: 154 }],
      reports: [report(R, { code_context: { status: 'ok', fileCount: 5, indexedFiles: 41 } }), report(OLD, { code_context: { status: 'ok', fileCount: 5 } })],
    })
    db.rpc = (fn: string, args?: Record<string, unknown>) => {
      const owner = fn === 'project_access_role' && db.table('projects').some((p) => p.id === args?.p_project_id && p.owner_id === args?.p_user_id)
      const rpcResult = { data: owner ? 'owner' : null, error: null }
      const pending = Promise.resolve(rpcResult) as Promise<typeof rpcResult> & { maybeSingle: () => Promise<typeof rpcResult> }
      pending.maybeSingle = () => Promise.resolve(rpcResult)
      return pending as never
    }
  })

  it('offers it on a report diagnosed at 41 files when 154 are indexed now; an older report gets null', async () => {
    const get = async (id: string) => (await (await app.request(`/v1/admin/reports/${id}`)).json()) as { data: { diagnose_again: unknown } }
    expect((await get(R)).data.diagnose_again).toEqual({ offer: true, indexedAtDiagnosis: 41, indexedNow: 154 })
    expect((await get(OLD)).data.diagnose_again).toBeNull()
  })
})
