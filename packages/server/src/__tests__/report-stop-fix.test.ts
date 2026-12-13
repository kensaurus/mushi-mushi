/**
 * FILE: report-stop-fix.test.ts
 * PURPOSE: "Stop this fix" on the bug page (POST /v1/admin/reports/:id/stop-fix,
 *          report c87a84a3). A drafting fix could only be stopped on Fixes or
 *          Pipeline; the bug page offered no Stop.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { deriveReportFixTruth, type TruthAttempt } from '../../supabase/functions/_shared/fix-report-truth.ts'
import { deriveBugState, STOPPED_LINE } from '../../supabase/functions/_shared/bug-state.ts'

const P = '1000000e-0000-4000-8000-000000000001'
const R1 = '2000000e-0000-4000-8000-000000000001'
const R2 = '2000000e-0000-4000-8000-000000000002'
const USER = '3000000e-0000-4000-8000-000000000001'
const VIEWER = '3000000e-0000-4000-8000-000000000002'
const LANE = '4000000e-0000-4000-8000-000000000001'
const HOST = '5000000e-0000-4000-8000-000000000001'
const CLAIM = '6000000e-0000-4000-8000-000000000001'

let db: FakeDb
let caller = USER
const audit = vi.fn(async () => {})

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', caller)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: (...args: unknown[]) => audit(...(args as [])) }))
const cancelCloud = vi.fn(async (fake: FakeDb, input: { attemptId: string; kind: string }) => {
  const row = fake.table('fix_attempts').find((a) => a.id === input.attemptId)
  if (row) Object.assign(row, { status: 'cancelled', error: 'Cancelled by operator.' })
  return { vendorCancelled: input.kind === 'cursor_cloud' }
})
vi.mock('../../supabase/functions/_shared/agent-adapters.ts', () => ({
  cancelCloudAgentAttempt: (...args: unknown[]) => cancelCloud(...(args as [FakeDb, { attemptId: string; kind: string }])),
}))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = {
    env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : undefined) },
  }
  const { registerReportStopFixRoutes } = await import('../../supabase/functions/api/routes/report-stop-fix.ts')
  app = new Hono()
  registerReportStopFixRoutes(app as never)
})

const FUTURE = new Date(Date.now() + 30 * 60_000).toISOString()

beforeEach(() => {
  caller = USER
  audit.mockClear()
  cancelCloud.mockClear()
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', owner_id: USER }],
    project_members: [{ project_id: P, user_id: VIEWER, role: 'viewer' }],
    reports: [
      { id: R1, project_id: P, status: 'classified', source: 'widget' },
      { id: R2, project_id: P, status: 'classified', source: 'widget' },
    ],
    work_hosts: [{ id: HOST, owner_user_id: USER, hostname: 'box', api_key_id: 'k1', revoked_at: null }],
    work_lanes: [{ id: LANE, name: 'app-lane', host_id: HOST, project_id: P, mode: 'fix' }],
    work_claims: [{ id: CLAIM, lane_id: LANE, host_id: HOST, project_id: P, report_id: R1, kind: 'fix', status: 'active', lease_until: FUTURE }],
    work_queue: [],
    fix_dispatch_jobs: [],
    fix_attempts: [{ id: 'a1', report_id: R1, project_id: P, status: 'running', created_at: '2026-12-13T09:00:00Z' }],
  }, { autoId: true })
  db.rpc = (fn: string, args?: Record<string, unknown>) => {
    let role: string | null = null
    if (fn === 'project_access_role') {
      if (db.table('projects').some((p) => p.id === args?.p_project_id && p.owner_id === args?.p_user_id)) role = 'owner'
      else role = (db.table('project_members').find((m) => m.project_id === args?.p_project_id && m.user_id === args?.p_user_id)?.role as string) ?? null
    }
    const rpcResult = { data: role, error: null }
    const pending = Promise.resolve(rpcResult) as Promise<typeof rpcResult> & { maybeSingle: () => Promise<typeof rpcResult> }
    pending.maybeSingle = () => Promise.resolve(rpcResult)
    return pending as never
  }
})

async function stop(reportId: string) {
  const res = await app.request(`/v1/admin/reports/${reportId}/stop-fix`, { method: 'POST' })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message?: string } } }
}

/** The bug page's state from the rows the route left behind. */
function bugStateOf(reportId: string) {
  const attempts = db.table('fix_attempts').filter((a) => a.report_id === reportId) as unknown as TruthAttempt[]
  const truth = deriveReportFixTruth({ reportId, report: { id: reportId, status: 'classified' }, attempts })
  return deriveBugState({ report: { status: 'classified', source: 'widget', confidence: 0.9, diagnosed: true }, truth, attempts })
}

describe('POST /v1/admin/reports/:id/stop-fix', () => {
  // mushi-report: c87a84a3-eeeb-4321-90e8-49e4026014fb
  it('stops a local worker run, cancels the attempt, and the bug page then reads stopped', async () => {
    expect(bugStateOf(R1)).toMatchObject({ state: 'drafting', stop_offered: true })
    const res = await stop(R1)
    expect(res.status).toBe(200)
    expect(db.table('work_claims')[0]).toMatchObject({ status: 'done', outcome: 'stopped' })
    expect(String(db.table('work_claims')[0]!.detail)).toBe('Stopped: stopped from the bug page.')
    expect(db.table('fix_attempts')[0]).toMatchObject({ status: 'cancelled', error: 'Stopped from the bug page.' })
    expect(res.json.data?.message).toBe('Stopped the fix that was running on app-lane; the machine ends it within a minute.')
    expect(db.table('reports').find((r) => r.id === R1)?.status).toBe('classified')
    expect(audit).toHaveBeenCalledWith(expect.anything(), P, USER, 'fix_dispatch.cancelled', 'report', R1, expect.objectContaining({ source: 'bug_page_stop' }))
    expect(bugStateOf(R1)).toMatchObject({ state: 'diagnosed', line: STOPPED_LINE })
  })

  it('stops a running cloud agent at its vendor', async () => {
    db.table('fix_attempts').push({ id: 'a2', report_id: R2, project_id: P, status: 'running', created_at: '2026-12-13T09:00:00Z' })
    db.table('fix_dispatch_jobs').push({
      id: 'j2', project_id: P, report_id: R2, status: 'running', fix_attempt_id: 'a2',
      dispatch_metadata: { cloud_agent: { kind: 'cursor_cloud', externalAgentId: 'agent-1', externalRunId: 'run-1' } },
    })
    const res = await stop(R2)
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'cancelled' })
    expect(cancelCloud).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ attemptId: 'a2', kind: 'cursor_cloud' }))
    expect(res.json.data?.message).toBe('Stopped the cloud fix that was running.')
    expect(bugStateOf(R2).line).toBe(STOPPED_LINE)
  })

  it('cancels a queued fix that had not started', async () => {
    db.table('fix_dispatch_jobs').push({ id: 'j3', project_id: P, report_id: R2, status: 'queued' })
    const res = await stop(R2)
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'cancelled' })
    expect(res.json.data?.message).toBe('Cancelled the cloud fix that had not started.')
  })

  it('answers 409 when nothing is running, and changes nothing', async () => {
    const res = await stop(R2)
    expect(res.status).toBe(409)
    expect(res.json.error?.code).toBe('NOTHING_RUNNING')
    expect(audit).not.toHaveBeenCalled()
  })

  it('refuses a viewer and leaves the run going', async () => {
    caller = VIEWER
    const res = await stop(R1)
    expect(res.status).toBe(403)
    expect(db.table('work_claims')[0]).toMatchObject({ status: 'active' })
    expect(db.table('fix_attempts')[0]).toMatchObject({ status: 'running' })
  })

  it('a report in no app the caller reaches is a 404', async () => {
    caller = '3000000e-0000-4000-8000-0000000000ff'
    const res = await stop(R1)
    expect(res.status).toBe(404)
    expect(db.table('work_claims')[0]).toMatchObject({ status: 'active' })
  })
})
