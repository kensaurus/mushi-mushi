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
  uploads: [] as Array<{ key: string; contentType: string; size: number }>,
  stored: [] as number[][],
  uploadFails: false,
  deleted: [] as string[],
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
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({
  getStorageAdapter: async () => ({
    upload: async (i: { key: string; body: Uint8Array; contentType: string }) => {
      if (state.uploadFails) throw new Error('bucket away')
      state.uploads.push({ key: i.key, contentType: i.contentType, size: i.body.length })
      state.stored.push([...i.body])
      return { url: null, storagePath: `storage://supabase/screenshots/${i.key}` }
    },
  }),
}))
vi.mock('../../supabase/functions/_shared/report-objects.ts', () => ({
  deleteStoredObject: async (_db: unknown, _project: string, path: string) => {
    state.deleted.push(path)
    return true
  },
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
  async call(projectId: string, body: unknown, opts: { badJson?: boolean; evidenceOf?: string; key?: string } = {}): Promise<Res> {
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
        header: (name: string) => (name === 'Idempotency-Key' ? opts.key : undefined),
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
  state.uploads = []
  state.uploadFails = false
  state.deleted = []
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

// The parts of a PNG and of a JPEG, 2 x 3 dots. The server reads no checksums and no dots, so both are made up.
const text = (s: string) => [...Buffer.from(s, 'latin1')]
const chunk = (type: string, data: number[]) => [0, 0, data.length >> 8, data.length & 255, ...text(type), ...data, 1, 2, 3, 4]
const png = (...between: number[][]) => [0x89, ...text('PNG'), 13, 10, 26, 10, ...chunk('IHDR', [0, 0, 0, 2, 0, 0, 0, 3, 8, 6, 0, 0, 0]), ...between.flat(), ...chunk('IDAT', [7, 7, 7]), ...chunk('IEND', [])]
const segment = (marker: number, data: number[]) => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data]
const JFIF = segment(0xe0, [...text('JFIF\0'), 1, 1, 0, 0, 72, 0, 72, 0, 0])
const FRAME = segment(0xc0, [8, 0, 3, 0, 2, 1, 1, 0x11, 0])
// Two passes, with a kept 0xff and a restart mark between the dots, as a progressive JPEG has them.
const DOTS = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 9, 0xff, 0, 9, 0xff, 0xd0, 9]
const jpeg = (...between: number[][]) => [0xff, 0xd8, ...JFIF, ...between.flat(), ...FRAME, ...DOTS, ...DOTS, 0xff, 0xd9]
const url = (type: string, bytes: number[]) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`

describe('a picture with the report', () => {
  const PNG = png()
  const JPEG = jpeg()
  const words = { title: 'The total is wrong', description: 'The total is wrong' }

  it('is stored in the folder of its app and goes with the report from the start', async () => {
    const { db, app } = setup()
    const res = await app.call(P1, { ...words, screenshotDataUrl: url('image/png', PNG) })
    expect(res.status).toBe(201)
    expect(state.uploads).toEqual([{ key: expect.stringMatching(new RegExp(`^${P1}/[0-9a-f-]{36}\\.png$`)), contentType: 'image/png', size: PNG.length }])
    expect(rows(db, 'reports')[0]).toMatchObject({ screenshot_path: `storage://supabase/screenshots/${state.uploads[0].key}` })
    expect(JSON.stringify(rows(db, 'reports')[0])).not.toContain('base64')
  })

  it('is what its bytes say, not what it is called', async () => {
    const { db, app } = setup()
    expect((await app.call(P1, { ...words, screenshotDataUrl: url('image/png', JPEG) })).status).toBe(201)
    expect(state.uploads[0]).toMatchObject({ contentType: 'image/jpeg', key: expect.stringMatching(/\.jpg$/) })
    for (const bad of [url('image/png', [...Buffer.from('<svg onload=x>')]), url('text/html', PNG), 'data:image/png;base64,%%%', 'https://example.com/a.png', '']) {
      const res = await app.call(P1, { ...words, screenshotDataUrl: bad })
      expect(res.status, bad).toBe(422)
      expect(res.body.error?.code).toBe('PICTURE_TYPE')
    }
    expect(rows(db, 'reports')).toHaveLength(1)
  })

  it('is stored without what it carries beside the picture: the place, the device, words, a second picture', async () => {
    const { app } = setup()
    const PLACE = text('GPS 12.3456 N 65.4321 E, a phone')
    const beside: Array<[string, number[], number[]]> = [
      ['image/jpeg', JPEG, jpeg(segment(0xe1, PLACE), segment(0xe2, PLACE), segment(0xed, PLACE), segment(0xef, PLACE), segment(0xfe, PLACE))],
      ['image/jpeg', JPEG, [...JPEG, ...jpeg(segment(0xe1, PLACE))]],
      ['image/jpeg', JPEG, [...JPEG.slice(0, -2 - DOTS.length), ...segment(0xe1, PLACE), ...DOTS, 0xff, 0xff, 0xd9]],
      ['image/jpeg', JPEG.filter((_, i) => i < 2 || i >= 2 + JFIF.length), [0xff, 0xd8, ...segment(0xe0, [...text('JFXX\0'), 0x10, ...PLACE]), ...JPEG.slice(2 + JFIF.length)]],
      ['image/png', PNG, png(chunk('eXIf', PLACE), chunk('tEXt', PLACE), chunk('iTXt', PLACE), chunk('zTXt', PLACE), chunk('prVt', PLACE))],
      ['image/png', PNG, [...PNG, ...PLACE]],
    ]
    for (const [type, clean, sent] of beside) {
      state.stored.length = 0
      expect((await app.call(P1, { ...words, screenshotDataUrl: url(type, sent) })).status).toBe(201)
      expect(Buffer.from(state.stored[0]).toString('latin1')).not.toContain('GPS')
      expect(state.stored[0]).toEqual(clean)
    }
  })

  it('keeps how a JPEG stores its colours, and nothing else under that mark', async () => {
    const { app } = setup()
    const ADOBE = [...text('Adobe'), 0, 100, 0, 0, 0, 0, 2]
    const marked = jpeg(segment(0xee, ADOBE))
    await app.call(P1, { ...words, screenshotDataUrl: url('image/jpeg', marked) })
    expect(state.stored.at(-1)).toEqual(marked)
    for (const other of [[...ADOBE, ...text('GPS')], [...text('Phone'), ...ADOBE.slice(5)], ADOBE.slice(0, -1)]) {
      await app.call(P1, { ...words, screenshotDataUrl: url('image/jpeg', jpeg(segment(0xee, other))) })
      expect(state.stored.at(-1)).toEqual(JPEG)
    }
  })

  it('keeps what its colours need, and one that is cut off is refused', async () => {
    const { db, app } = setup()
    const coloured = png(chunk('gAMA', [0, 0, 1, 1]), chunk('PLTE', [1, 2, 3]), chunk('tRNS', [1]))
    await app.call(P1, { ...words, screenshotDataUrl: url('image/png', coloured) })
    expect(state.stored.at(-1)).toEqual(coloured)
    for (const cut of [PNG.slice(0, -5), JPEG.slice(0, -2), JPEG.slice(0, 40)]) {
      const res = await app.call(P1, { ...words, screenshotDataUrl: url('image/png', cut) })
      expect([res.status, res.body.error?.code]).toEqual([422, 'PICTURE_TYPE'])
    }
    expect(rows(db, 'reports')).toHaveLength(1)
  })

  it('goes only with a signed-in person: with an API key nothing is filed or counted, and it says why', async () => {
    const { db, app } = setup()
    state.authMethod = 'apiKey'
    const res = await app.call(P1, { ...words, screenshotDataUrl: url('image/png', PNG) })
    expect([res.status, res.body.error?.code]).toEqual([403, 'PICTURE_NEEDS_SIGN_IN'])
    expect(res.body.error?.message).toMatch(/API key/)
    expect([db.rpcCalls.length, state.uploads.length, rows(db, 'reports').length]).toEqual([0, 0, 0])
    expect((await app.call(P1, words)).status).toBe(201)

    // An agent's own account, signed in to the console, is a member like any other.
    state.authMethod = 'jwt'
    state.userId = 'agent-1'
    expect((await app.call(P1, { ...words, screenshotDataUrl: url('image/png', PNG) })).status).toBe(201)
    expect(state.uploads).toHaveLength(1)
  })

  it('over the size is refused before anything is counted, and says the limit', async () => {
    const { db, app } = setup()
    const res = await app.call(P1, { ...words, screenshotDataUrl: `data:image/png;base64,${'A'.repeat(2_100_000)}` })
    expect(res.status).toBe(413)
    expect(res.body.error?.message).toContain('1.5 MB')
    expect(db.rpcCalls).toHaveLength(0)
    expect(rows(db, 'reports')).toHaveLength(0)
  })

  it('that cannot be stored files nothing and says so', async () => {
    const { db, app } = setup()
    state.uploadFails = true
    const res = await app.call(P1, { ...words, screenshotDataUrl: url('image/png', PNG) })
    expect(res.status).toBe(503)
    expect(res.body.error?.message).toMatch(/nothing was filed/)
    expect(rows(db, 'reports')).toHaveLength(0)
    expect(state.classified).toHaveLength(0)
  })

  it('is removed again when the report cannot be stored', async () => {
    const { db, app } = setup()
    const from = db.from.bind(db)
    ;(db as unknown as { from: unknown }).from = (table: string) => (table === 'reports' ? { insert: async () => ({ error: { message: 'no' } }) } : from(table))
    expect((await app.call(P1, { ...words, screenshotDataUrl: url('image/png', PNG) })).status).toBe(500)
    expect(state.deleted).toEqual([`storage://supabase/screenshots/${state.uploads[0].key}`])
  })

  it('is not stored for a viewer or over the quota; a report without one says nothing about it', async () => {
    const { db, app } = setup()
    state.access = { allowed: true, role: 'viewer' }
    expect((await app.call(P1, { ...words, screenshotDataUrl: url('image/png', PNG) })).status).toBe(403)
    state.access = { allowed: true, role: 'member' }
    state.quotaAllowed = false
    expect((await app.call(P1, { ...words, screenshotDataUrl: url('image/png', PNG) })).status).toBe(402)
    expect(state.uploads).toHaveLength(0)
    state.quotaAllowed = true
    expect((await app.call(P1, words)).status).toBe(201)
    expect(rows(db, 'reports')[0]).not.toHaveProperty('screenshot_path')
  })
})

describe('the same report sent again (Idempotency-Key)', () => {
  const KEY = '7000000a-0000-4000-8000-000000000000'
  const body = { title: 'Total shows NaN', description: 'Leave the amount empty.' }

  it('gets the report it already filed; nothing is counted, stored or told twice', async () => {
    const { db, app } = setup()
    const first = await app.call(P1, body, { key: KEY })
    expect([first.status, first.body.data?.reportId]).toEqual([201, KEY])
    const calls = db.rpcCalls.length
    // Not even a full quota matters: it was filed before.
    state.quotaAllowed = false
    const second = await app.call(P1, body, { key: KEY.toUpperCase() })
    expect([second.status, second.body.data?.reportId, second.body.data?.title]).toEqual([201, KEY, 'Total shows NaN'])
    expect(rows(db, 'reports')).toHaveLength(1)
    expect(db.rpcCalls).toHaveLength(calls)
    expect(state.classified).toHaveLength(1)
    expect(state.audits).toHaveLength(1)
  })

  it("is refused when the key belongs to another person's report, another app's, or one from the widget", async () => {
    const { db, app } = setup()
    const own = { id: KEY, project_id: P1, title: 'x', status: 'new', custom_metadata: { source: 'admin_file', filed_by: 'u1' } }
    for (const other of [{ custom_metadata: { source: 'admin_file', filed_by: 'u2' } }, { project_id: '1000000b-0000-4000-8000-000000000000' }, { custom_metadata: null }]) {
      db.table('reports').splice(0, Infinity, { ...own, ...other })
      const res = await app.call(P1, body, { key: KEY })
      expect([res.status, res.body.error?.code, res.body.data]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED', undefined])
    }
    expect((await app.call(P1, body, { key: 'no-uuid' })).status).toBe(400)
  })

  it('sent twice at once: the second insert finds the first, and its picture does not stay', async () => {
    const { db, app } = setup()
    const from = db.from.bind(db)
    // Between the look and the insert the other request files it.
    ;(db as unknown as { from: unknown }).from = (table: string) => {
      const q = from(table) as unknown as { insert: (r: unknown) => unknown }
      if (table === 'reports') {
        q.insert = (row) => {
          if (rows(db, 'reports').length === 0) db.table('reports').push(row as Record<string, unknown>)
          return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } })
        }
      }
      return q
    }
    const res = await app.call(P1, { ...body, screenshotDataUrl: url('image/png', png()) }, { key: KEY })
    expect([res.status, res.body.data?.reportId]).toEqual([201, KEY])
    expect(state.deleted).toHaveLength(1)
    expect(state.classified).toHaveLength(0)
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
