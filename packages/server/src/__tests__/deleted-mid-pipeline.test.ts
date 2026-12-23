/**
 * FILE: packages/server/src/__tests__/deleted-mid-pipeline.test.ts
 * PURPOSE: A project and its report deleted while the pipeline still ran
 *          (2026-12-07 13:50-13:52 UTC) logged four Sentry errors for writes
 *          that had nothing left to point at: the report embedding
 *          (MUSHI-MUSHI-SERVER-4P) and the reporter notification claim
 *          (MUSHI-MUSHI-SERVER-26). Each is a warn now, but only when the
 *          parent is confirmed gone: the same foreign-key error for a row that
 *          still exists (a wrong id) stays an error, as does a failed check.
 *          fast-filter's deleted-report skip and classify-report's 404/500
 *          split (MUSHI-MUSHI-SERVER-41, -4Q) are pinned on the source.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const logged = vi.hoisted(() => ({ warn: [] as string[], error: [] as string[] }))
const state = vi.hoisted(() => ({ db: null as unknown }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = {
    info: () => {},
    debug: () => {},
    warn: (msg: string) => logged.warn.push(msg),
    error: (msg: string) => logged.error.push(msg),
    child: () => l,
  }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({
  createTrace: () => ({ id: 't', span: () => ({ end: () => {} }), end: async () => {} }),
}))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  resolveLlmKey: async () => ({ key: 'sk-env', source: 'env' }),
  markKeyStatus: async () => {},
  markKeyUsed: async () => {},
  projectOpenRouterPrivacy: async () => 'off',
}))
vi.mock('../../supabase/functions/_shared/llm-usage.ts', () => ({
  recordLlmUsage: async () => {},
  extractLlmUsage: () => ({}),
}))
vi.mock('../../supabase/functions/_shared/reputation.ts', () => ({ awardReportPointsOnce: vi.fn(async () => null) }))

type ErrorCodes = typeof import('../../supabase/functions/_shared/error-codes.ts')
type Embeddings = typeof import('../../supabase/functions/_shared/embeddings.ts')
type Notifications = typeof import('../../supabase/functions/_shared/notifications.ts')
let codes: ErrorCodes
let embeddings: Embeddings
let notifications: Notifications

beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'OPENAI_API_KEY' ? 'sk-env' : undefined) } })
  codes = await import('../../supabase/functions/_shared/error-codes.ts')
  embeddings = await import('../../supabase/functions/_shared/embeddings.ts')
  notifications = await import('../../supabase/functions/_shared/notifications.ts')
})

beforeEach(() => {
  logged.warn.length = 0
  logged.error.length = 0
})

const P = 'p-gone'
const R = 'r-gone'
const fk = (constraint: string) => ({ code: '23503', message: `insert or update violates foreign key constraint "${constraint}"` })

describe('isForeignKeyViolation and rowIsGone', () => {
  it('matches only 23503 naming the constraint', () => {
    expect(codes.isForeignKeyViolation(fk('a_fkey'), 'a_fkey')).toBe(true)
    expect(codes.isForeignKeyViolation(fk('b_fkey'), 'a_fkey')).toBe(false)
    expect(codes.isForeignKeyViolation({ code: '23505', message: 'a_fkey' }, 'a_fkey')).toBe(false)
    expect(codes.isForeignKeyViolation(null, 'a_fkey')).toBe(false)
  })

  it('is gone only when the read succeeds and finds nothing', async () => {
    expect(await codes.rowIsGone(makeFakeDb({ reports: [] }), 'reports', R)).toBe(true)
    expect(await codes.rowIsGone(makeFakeDb({ reports: [{ id: R }] }), 'reports', R)).toBe(false)
    expect(await codes.rowIsGone(makeFakeDb({ reports: [] }, { failRead: () => 'down' }), 'reports', R)).toBe(false)
    expect(await codes.rowIsGone({ from: () => { throw new Error('boom') } }, 'reports', R)).toBe(false)
  })
})

describe('report embedding for a deleted report (MUSHI-MUSHI-SERVER-4P)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }] }), { status: 200 }))
  })

  function dbWith(reports: Row[]): FakeDb {
    return makeFakeDb(
      { reports, report_embeddings: [] },
      { failWrite: (table) => (table === 'report_embeddings' ? fk('report_embeddings_report_id_fkey') : null) },
    )
  }

  it('is a warn when the report is gone', async () => {
    state.db = dbWith([])
    await embeddings.generateAndStoreEmbedding(R, 'text')
    expect(logged.warn).toContain('Embedding not stored: the report was deleted')
    expect(logged.error).toEqual([])
  })

  it('stays an error when the report still exists', async () => {
    state.db = dbWith([{ id: R, project_id: P }])
    await embeddings.generateAndStoreEmbedding(R, 'text')
    expect(logged.error).toContain('Failed to store embedding')
  })
})

describe('reporter notification for a deleted project (MUSHI-MUSHI-SERVER-26)', () => {
  function dbWith(seed: Record<string, Row[]>): FakeDb {
    return makeFakeDb(
      {
        project_settings: [{ project_id: P, reporter_updates_mode: 'auto' }],
        reports: [],
        projects: [],
        ...seed,
      },
      {
        autoId: true,
        failWrite: (table, op) =>
          table === 'notification_deliveries' && op === 'insert' ? fk('notification_deliveries_project_id_fkey') : null,
      },
    )
  }
  const fire = (db: FakeDb) =>
    notifications.createNotification(db as never, P, R, 'rk1_owner', 'classified', { message: 'Classified', reportId: R })

  it('is a warn when the project is gone', async () => {
    await fire(dbWith({}))
    expect(logged.warn).toContain('delivery skipped: the project or report was deleted')
    expect(logged.error).not.toContain('delivery_claim_failed')
  })

  it('stays an error when the project still exists', async () => {
    await fire(dbWith({ projects: [{ id: P, name: 'Acme' }] }))
    expect(logged.error).toContain('delivery_claim_failed')
  })
})

describe('Stage 2 for a deleted report (MUSHI-MUSHI-SERVER-41, -4Q), on the source', () => {
  const fn = (p: string) => readFileSync(resolve(__dirname, '../../supabase/functions', p), 'utf8')

  it('classify-report answers 404 only for a missing report; a failed read is a 500', () => {
    const src = fn('classify-report/index.ts')
    const read = src.slice(src.indexOf("const { data: report, error: fetchError } = await db"))
    expect(read.indexOf('.maybeSingle()')).toBeGreaterThan(-1)
    expect(read.indexOf('.maybeSingle()')).toBeLessThan(read.indexOf('if (fetchError)'))
    const failed = read.slice(read.indexOf('if (fetchError)'), read.indexOf('if (!report)'))
    expect(failed).toContain('status: 500')
    expect(failed).not.toContain('Report not found')
    expect(read.slice(read.indexOf('if (!report)'), read.indexOf('if (!report)') + 200)).toContain('status: 404')
  })

  it('fast-filter warns on a 404 only after confirming the report is gone, and does not stamp it', () => {
    const src = fn('fast-filter/index.ts')
    const start = src.indexOf('stage2Res.status === 404')
    const end = src.indexOf("log.error('Stage 2 returned non-2xx'")
    expect(start).toBeGreaterThan(-1)
    expect(start).toBeLessThan(end)
    const branch = src.slice(start, end)
    expect(branch).toContain("rowIsGone(db, 'reports', reportId)")
    expect(branch).toContain('log.warn(')
    expect(branch).not.toContain('processing_error')
  })

  it("classify-report's activation warns only for a project that is gone; a failed read or no organization stays an error", () => {
    const src = fn('classify-report/index.ts')
    const at = src.indexOf("log.warn('activated: project was deleted")
    expect(at).toBeGreaterThan(-1)
    const guard = src.slice(src.lastIndexOf('if (', at), at)
    expect(guard).toContain('!projErr && !proj')
    expect(src.slice(at)).toContain("log.error('activated: project lookup failed; event not emitted'")
  })
})
