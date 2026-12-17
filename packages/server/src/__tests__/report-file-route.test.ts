/**
 * FILE: report-file-route.test.ts
 * PURPOSE: POST /v1/admin/projects/:id/reports (file a free-form report from
 *          the console, `mushi reports file` or MCP `file_report`) through
 *          the real handler on an in-memory database:
 *            - validation (title 3..200, description 1..10000, severity enum,
 *              no unknown fields) answers 422 and writes nothing;
 *            - a caller without access gets 403, a viewer 403;
 *            - the per-app hourly limit answers 429, a limiter error 503;
 *            - the plan's monthly report quota answers 402 QUOTA_EXCEEDED, as
 *              SDK ingest does, and a filed report is metered (usage_events);
 *            - a filed report is stored with source 'api', queued for
 *              stage-1 triage, classified, and audited with how it was filed.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({
  db: null as unknown,
  authMethod: 'jwt' as 'jwt' | 'apiKey',
  userId: 'u1',
  access: { allowed: true, role: 'member' as string | null },
  classified: [] as Array<{ reportId: string; projectId: string }>,
  audits: [] as Array<{ action: string; resourceId?: string; metadata?: Record<string, unknown>; actorType?: string }>,
  rpcError: null as null | { message: string },
  quotaAllowed: true,
  background: [] as Promise<unknown>[],
}))

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({
  logAudit: async (
    _db: unknown,
    _project: string,
    _actor: string,
    action: string,
    _type: string,
    resourceId?: string,
    metadata?: Record<string, unknown>,
    context?: { actorType?: string },
  ) => {
    state.audits.push({ action, resourceId, metadata, actorType: context?.actorType })
  },
}))
vi.mock('../../supabase/functions/_shared/fix-decisions.ts', () => ({ isAgentAccount: (id: string) => id === 'agent-1' }))
vi.mock('../../supabase/functions/api/helpers.ts', () => ({
  triggerClassification: (reportId: string, projectId: string) => {
    state.classified.push({ reportId, projectId })
  },
}))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({
  checkIngestQuota: async () =>
    state.quotaAllowed
      ? { allowed: true }
      : { allowed: false, used: 1000, limit: 1000, plan: { display_name: 'Hobby' }, reason: 'over_quota', periodResetsAt: '2026-11-01T00:00:00Z', retryAfterSeconds: 3600 },
}))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({
  runInBackground: (task: Promise<unknown>) => {
    state.background.push(task)
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) =>
    c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  callerCanAccessProject: async () => state.access,
}))

let routes: typeof import('../../supabase/functions/api/routes/report-file.ts')
let shared: typeof import('../../supabase/functions/_shared/report-file.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/report-file.ts')
  shared = await import('../../supabase/functions/_shared/report-file.ts')
})

const P1 = '1000000a-0000-4000-8000-000000000000'
const PATH = '/v1/admin/projects/:id/reports'
const EVIDENCE_PATH = '/v1/admin/projects/:id/reports/:reportId/evidence'

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } }
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; path: string; handlers: Handler[] }> = []
  post(path: string, ...h: Handler[]) {
    this.routes.push({ method: 'POST', path, handlers: h })
  }
  put(path: string, ...h: Handler[]) {
    this.routes.push({ method: 'PUT', path, handlers: h })
  }
  async call(projectId: string, body: unknown, opts: { badJson?: boolean; evidenceOf?: string } = {}): Promise<Res> {
    const route = this.routes.find((r) => (opts.evidenceOf ? r.method === 'PUT' && r.path === EVIDENCE_PATH : r.method === 'POST' && r.path === PATH))
    if (!route) throw new Error('route not registered')
    const vars: Record<string, unknown> = { userId: state.userId, authMethod: state.authMethod }
    const c = {
      req: {
        json: async () => {
          if (opts.badJson) throw new SyntaxError('bad json')
          return body
        },
        param: (k: string) => (k === 'id' ? projectId : k === 'reportId' ? opts.evidenceOf : undefined),
        header: () => undefined,
      },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => {
        vars[k] = v
      },
      json: (b: unknown, status = 200) => ({ body: b, status }),
      header: () => {},
    }
    return (await route.handlers[route.handlers.length - 1](c)) as Res
  }
}

function setup(): { db: FakeDb; app: FakeApp } {
  const db = makeFakeDb({ reports: [], processing_queue: [] }, { autoId: true })
  const realRpc = db.rpc.bind(db)
  ;(db as unknown as { rpc: unknown }).rpc = async (fn: string, args: Record<string, unknown>) => {
    await realRpc(fn, args)
    return state.rpcError ? { data: null, error: state.rpcError } : { data: null, error: null }
  }
  state.db = db
  const app = new FakeApp()
  routes.registerReportFileRoutes(app as never)
  return { db, app }
}

beforeEach(() => {
  state.authMethod = 'jwt'
  state.userId = 'u1'
  state.access = { allowed: true, role: 'member' }
  state.classified = []
  state.audits = []
  state.rpcError = null
  state.quotaAllowed = true
  state.background = []
})

const rows = (db: FakeDb, table: string) => (db as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables[table] ?? []

describe('parseFileReportBody', () => {
  it('trims, strips control characters and accepts the optional fields', () => {
    const r = shared.parseFileReportBody({ title: '  Login\u0007 fails  ', description: 'Steps:\r\n1. open', severity: 'high', component: ' auth ' })
    expect(r).toEqual({ ok: true, value: { title: 'Login fails', description: 'Steps:\n1. open', severity: 'high', component: 'auth' } })
  })

  it('names every bad field', () => {
    const r = shared.parseFileReportBody({ title: 'ab', description: '', severity: 'urgent' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('VALIDATION_ERROR')
      expect(r.error.message).toMatch(/title/)
      expect(r.error.message).toMatch(/description/)
      expect(r.error.message).toMatch(/severity/)
    }
  })

  it('caps lengths and refuses unknown fields', () => {
    expect(shared.parseFileReportBody({ title: 'x'.repeat(201), description: 'd' }).ok).toBe(false)
    expect(shared.parseFileReportBody({ title: 'ok title', description: 'd'.repeat(10_001) }).ok).toBe(false)
    expect(shared.parseFileReportBody({ title: 'ok title', description: 'd', project_id: P1 }).ok).toBe(false)
    expect(shared.parseFileReportBody(null).ok).toBe(false)
  })
})

describe('POST /v1/admin/projects/:id/reports', () => {
  it('files a report, queues and classifies it, and audits how it was filed', async () => {
    const { db, app } = setup()
    state.authMethod = 'apiKey'
    const res = await app.call(P1, { title: 'Checkout total wrong', description: 'Adds tax twice.', severity: 'high', component: 'checkout' })
    expect(res.status).toBe(201)
    const id = res.body.data?.reportId as string
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    const [report] = rows(db, 'reports')
    expect(report).toMatchObject({
      id,
      project_id: P1,
      title: 'Checkout total wrong',
      description: 'Adds tax twice.',
      severity: 'high',
      component: 'checkout',
      source: 'api',
      status: 'new',
      reporter_token_hash: 'admin-filed',
      custom_metadata: { source: 'admin_file', filed_via: 'api_key', filed_by: 'u1', filed_severity: 'high', filed_component: 'checkout' },
    })
    expect(rows(db, 'processing_queue')).toEqual([expect.objectContaining({ report_id: id, project_id: P1, stage: 'stage1', status: 'pending' })])
    expect(state.classified).toEqual([{ reportId: id, projectId: P1 }])
    expect(state.audits).toEqual([
      expect.objectContaining({ action: 'report.created', resourceId: id, actorType: 'api_key', metadata: expect.objectContaining({ via: 'api_key' }) }),
    ])
    expect(db.rpcCalls).toEqual([
      { fn: 'scoped_rate_limit_claim', args: { p_user_id: P1, p_scope: 'admin_report_file', p_max_per_window: 30, p_window: '1 hour' } },
    ])
    // Metered like an SDK report.
    await Promise.all(state.background)
    expect(rows(db, 'usage_events')).toEqual([
      expect.objectContaining({ project_id: P1, event_name: 'reports_ingested', quantity: 1, metadata: { report_id: id, source: 'admin_file' } }),
    ])
  })

  it("answers 402 QUOTA_EXCEEDED over the plan's monthly quota, filing, classifying and metering nothing", async () => {
    const { db, app } = setup()
    state.quotaAllowed = false
    const res = await app.call(P1, { title: 'fine title', description: 'x' })
    expect(res.status).toBe(402)
    expect(res.body.error?.code).toBe('QUOTA_EXCEEDED')
    expect(rows(db, 'reports')).toHaveLength(0)
    expect(rows(db, 'usage_events')).toHaveLength(0)
    expect(state.classified).toHaveLength(0)
    expect(state.background).toHaveLength(0)
  })

  it('leaves severity and component to triage when not given', async () => {
    const { db, app } = setup()
    const res = await app.call(P1, { title: 'Blank page on /settings', description: 'White screen.' })
    expect(res.status).toBe(201)
    const [report] = rows(db, 'reports')
    expect(report.severity).toBeUndefined()
    expect(report.component).toBeUndefined()
    expect(report.custom_metadata).toEqual({ source: 'admin_file', filed_via: 'console', filed_by: 'u1' })
    expect(report.category).toBe('other')
    expect(state.audits[0].actorType).toBe('user')
  })

  it('takes the kind of issue from the widget categories, and refuses any other', async () => {
    const { db, app } = setup()
    const res = await app.call(P1, { title: 'Account page takes 5 s to open', description: 'Tap Account; blank for 5 s.', category: 'slow' })
    expect(res.status).toBe(201)
    const [report] = rows(db, 'reports')
    expect(report).toMatchObject({ category: 'slow', user_category: 'slow' })
    expect(shared.parseFileReportBody({ title: 'ok title', description: 'd', category: 'feature' }).ok).toBe(false)
  })

  it('answers 422 on a bad body and 400 on bad JSON or a bad id, writing nothing', async () => {
    const { db, app } = setup()
    expect((await app.call(P1, { title: 'no' , description: 'x' })).status).toBe(422)
    expect((await app.call(P1, {}, { badJson: true })).status).toBe(400)
    expect((await app.call('not-a-uuid', { title: 'fine title', description: 'x' })).status).toBe(400)
    expect(rows(db, 'reports')).toHaveLength(0)
    expect(db.rpcCalls).toHaveLength(0)
    expect(state.classified).toHaveLength(0)
  })

  it('refuses callers without access and viewers', async () => {
    const { db, app } = setup()
    state.access = { allowed: false, role: null }
    expect((await app.call(P1, { title: 'fine title', description: 'x' })).status).toBe(403)
    state.access = { allowed: true, role: 'viewer' }
    const viewer = await app.call(P1, { title: 'fine title', description: 'x' })
    expect(viewer.status).toBe(403)
    expect(viewer.body.error?.message).toMatch(/read-only/)
    expect(rows(db, 'reports')).toHaveLength(0)
  })

  it('answers 429 over the hourly limit and 503 when the limiter fails, filing nothing', async () => {
    const { db, app } = setup()
    state.rpcError = { message: 'rate_limit_exceeded' }
    const limited = await app.call(P1, { title: 'fine title', description: 'x' })
    expect(limited.status).toBe(429)
    expect(limited.body.error?.code).toBe('RATE_LIMITED')
    state.rpcError = { message: 'connection reset' }
    const down = await app.call(P1, { title: 'fine title', description: 'x' })
    expect(down.status).toBe(503)
    expect(rows(db, 'reports')).toHaveLength(0)
    expect(state.classified).toHaveLength(0)
  })

  it("queue.laneId puts the filed report at the end of the caller's lane; a lane of another app files nothing", async () => {
    const { db, app } = setup()
    const LANE = '7000000a-0000-4000-8000-000000000000'
    const OTHER = '7000000b-0000-4000-8000-000000000000'
    db.table('work_lanes').push({ id: LANE, project_id: P1, host_id: 'h1' }, { id: OTHER, project_id: '1000000b-0000-4000-8000-000000000000', host_id: 'h1' })
    db.table('work_hosts').push({ id: 'h1', owner_user_id: 'u1', revoked_at: null })
    const wrong = await app.call(P1, { title: 'Checkout total wrong', description: 'Adds tax twice.', queue: { laneId: OTHER } })
    expect(wrong.status).toBe(404)
    expect(rows(db, 'reports')).toHaveLength(0)
    const res = await app.call(P1, { title: 'Checkout total wrong', description: 'Adds tax twice.', queue: { laneId: LANE } })
    expect(res.status).toBe(201)
    expect(res.body.data?.queued).toEqual({ laneId: LANE })
    expect(db.table('work_queue')).toEqual([expect.objectContaining({ lane_id: LANE, project_id: P1, report_id: res.body.data?.reportId, source: 'report_file', added_by: 'u1' })])
  })

  it('a "Captures only" lane files nothing: it never fixes code', async () => {
    const { db, app } = setup()
    const LANE = '7000000c-0000-4000-8000-000000000000'
    db.table('work_lanes').push({ id: LANE, project_id: P1, host_id: 'h1', mode: 'fix', min_severity: 'captures_only' })
    db.table('work_hosts').push({ id: 'h1', owner_user_id: 'u1', revoked_at: null })
    const res = await app.call(P1, { title: 'Checkout total wrong', description: 'Adds tax twice.', queue: { laneId: LANE } })
    expect(res.status).toBe(409)
    expect(res.body.error?.message).toMatch(/takes captures only/)
    expect(rows(db, 'reports')).toHaveLength(0)
    expect(db.table('work_queue')).toHaveLength(0)
  })
})

describe('how a filed report is known (ADR 0143)', () => {
  const RUN = '8000000a-0000-4000-8000-000000000000'
  const body = { title: 'Open table', description: 'Anyone can read it.' }
  const withAudit = (db: FakeDb) => {
    db.table('skill_pipeline_runs').push(
      { id: RUN, project_id: P1, root_skill_slug: 'plan-rls-audit', verifies_run_id: null, status: 'completed' },
      { id: 'check', project_id: P1, root_skill_slug: 'plan-rls-audit', verifies_run_id: RUN, avoid_family: 'claude', status: 'completed' },
    )
    db.table('skill_pipeline_step_runs').push({ run_id: RUN, step_index: 0, status: 'passed', model: 'gemini-3-pro', output: 'the audit' }, { run_id: 'check', status: 'passed', model: 'claude-opus-5-5', output: '```json\n{"verdicts":[{"finding":"1. Open table","verdict":"confirmed"}]}\n```' })
  }

  it("an agent's account in a console session files as an agent, not as the team; a person's says nothing", async () => {
    const { db, app } = setup()
    state.userId = 'agent-1'
    expect((await app.call(P1, body)).status).toBe(201)
    expect(rows(db, 'reports')[0]).toMatchObject({ reporter_kind: 'agent', known_by: 'inferred', evidence_level: 'suspected', custom_metadata: { filed_via: 'console' } })
    state.userId = 'u1'
    expect((await app.call(P1, body)).status).toBe(201)
    // The insert trigger decides a person's: lived, with no evidence level.
    for (const column of ['reporter_kind', 'known_by', 'evidence_level']) expect(rows(db, 'reports')[1]).not.toHaveProperty(column)
  })

  it('verified comes only from the stored verdict of another model family', async () => {
    const { db, app } = setup()
    withAudit(db)
    state.userId = 'agent-1'
    expect((await app.call(P1, { ...body, evidenceLevel: 'verified' })).status).toBe(422)
    const ok = await app.call(P1, { ...body, riskKind: 'security', auditRun: { id: RUN, finding: 'Open table' } })
    expect(ok.body.data).toMatchObject({ known_by: 'inferred', evidence_level: 'verified' })
    expect(rows(db, 'reports')[0]).toMatchObject({ evidence_checks: ['second_model'], author_model: 'gemini-3-pro', checked_by: 'claude-opus-5-5' })
    expect(rows(db, 'reports')[0]).toMatchObject({ risk_kind: 'security', detector: 'audit:plan-rls-audit', custom_metadata: { evidence: { run_id: RUN, finding: 'Open table', verdict: 'confirmed', verify_run_id: 'check' } } })
    const unchecked = await app.call(P1, { ...body, auditRun: { id: RUN, finding: 'Another one' } })
    expect(unchecked.body.data).toMatchObject({ evidence_level: 'suspected' })
    const missing = await app.call(P1, { ...body, auditRun: { id: '8000000b-0000-4000-8000-000000000000', finding: 'x' } })
    expect([missing.status, missing.body.error?.code]).toEqual([422, 'AUDIT_RUN_NOT_FOUND'])
    expect(rows(db, 'reports')).toHaveLength(2)
  })

  it('over the day\'s places an audit files nothing; a checked security hole and what someone ran into still go in (ADR 0145)', async () => {
    const { db, app } = setup()
    withAudit(db)
    state.userId = 'agent-1'
    const scopes = () => (db as unknown as { rpcCalls: Array<{ args: { p_scope?: string } }> }).rpcCalls.map((c) => c.args.p_scope)
    state.rpcError = { message: 'rate_limit_exceeded: scope=audit_report_file' }
    const held = await app.call(P1, body)
    expect([held.status, held.body.error]).toEqual([429, expect.objectContaining({ code: 'FILING_LIMIT', allowedToday: 1, closedPerDay: 0 })])
    expect(scopes()).toEqual(['audit_report_file'])
    expect(rows(db, 'reports')).toHaveLength(0)
    state.rpcError = null
    for (const free of [{ riskKind: 'security', auditRun: { id: RUN, finding: 'Open table' } }, { knownBy: 'lived' }]) {
      db.rpcCalls.length = 0
      expect((await app.call(P1, { ...body, ...free })).status).toBe(201)
      expect(scopes()).toEqual(['admin_report_file'])
    }
  })

  const ID = '9000000a-0000-4000-8000-000000000000'
  const stored = (over: Record<string, unknown>) => ({ id: ID, project_id: P1, known_by: 'inferred', evidence_level: 'suspected', evidence_checks: [], author_model: null, risk_kind: null, detector: null, reporter_kind: 'agent', custom_metadata: { source: 'admin_file', security_check: { later: {} } }, ...over })

  it('a filed finding can be raised later, keeps its other metadata, and is never lowered', async () => {
    const { db, app } = setup()
    withAudit(db)
    db.table('reports').push(stored({}))
    const res = await app.call(P1, { auditRun: { id: RUN, finding: '1' } }, { evidenceOf: ID })
    expect(res.status).toBe(200)
    expect(rows(db, 'reports')[0]).toMatchObject({ evidence_level: 'verified', custom_metadata: { source: 'admin_file', security_check: { later: {} }, evidence: { verdict: 'confirmed' } } })
    await app.call(P1, { reproduced: 'Read the table with the public key.' }, { evidenceOf: ID })
    expect(rows(db, 'reports')[0]).toMatchObject({ evidence_level: 'reproduced', custom_metadata: { evidence: { verdict: 'confirmed', reproduced: 'Read the table with the public key.' } } })
    await app.call(P1, { auditRun: { id: RUN, finding: 'Another one' } }, { evidenceOf: ID })
    expect(rows(db, 'reports')[0]).toMatchObject({ evidence_level: 'reproduced' })
    expect(state.audits.map((a) => a.action)).toEqual(['report.evidence_set', 'report.evidence_set', 'report.evidence_set'])
  })

  it("nobody relabels a user's own report as read in code, which would take it out of the promises", async () => {
    const { db, app } = setup()
    db.table('reports').push(stored({ known_by: 'lived', evidence_level: null, reporter_kind: 'end_user' }))
    for (const change of [{ knownBy: 'inferred' }, { riskKind: 'security' }]) {
      const res = await app.call(P1, change, { evidenceOf: ID })
      expect([res.status, res.body.error?.code]).toEqual([409, 'PERSON_REPORT'])
    }
    // Reproducing what they lived is welcome, and it stays theirs.
    expect((await app.call(P1, { reproduced: 'Pressed Save twice on a slow network.' }, { evidenceOf: ID })).status).toBe(200)
    expect(rows(db, 'reports')[0]).toMatchObject({ known_by: 'lived', evidence_level: 'reproduced' })
    // The team's own report: a person may say it better, an agent may not.
    rows(db, 'reports')[0]!.reporter_kind = 'operator'
    state.userId = 'agent-1'
    expect((await app.call(P1, { knownBy: 'inferred' }, { evidenceOf: ID })).status).toBe(409)
    state.userId = 'u1'
    expect((await app.call(P1, { knownBy: 'inferred' }, { evidenceOf: ID })).status).toBe(200)
  })
})
