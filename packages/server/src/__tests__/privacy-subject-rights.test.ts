/**
 * DPA review: subject export (G-07), Langfuse erasure (G-13), log retention
 * (G-12), the first-report cap (G-03), Discord notices (SP-1), the Cursor
 * platform key (SP-6) and the console DSAR buttons (G-14).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  withSentry: (_n: string, h: unknown) => h,
  reportError: vi.fn(),
  reportMessage: vi.fn(),
}))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({
  startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }),
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  requireServiceRoleAuth: () => null,
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({ listPlans: async () => [] }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({
  getStorageAdapter: async () => ({ delete: async () => {} }),
  getStorageSettings: async () => null,
}))
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({
  loadIdentitySecret: async () => 'secret',
  verifyHs256: async () => null,
}))

let envVars: Record<string, string | undefined> = {}
const stubDeno = () =>
  vi.stubGlobal('Deno', { serve: () => {}, env: { get: (k: string) => envVars[k], toObject: () => ({}) } })
stubDeno()

const { eraseSubject, exportSubject } = await import('../../supabase/functions/api/routes/erase-subject.ts')
const { deleteLangfuseTraces } = await import('../../supabase/functions/_shared/langfuse-delete.ts')
const { exportSubjectData } = await import('../../supabase/functions/_shared/report-objects.ts')
const { firstReportKeepExpired, FIRST_REPORT_KEEP_DAYS, sweepOperationalLogs, DEFAULT_LOG_RETENTION_DAYS } = await import(
  '../../supabase/functions/retention-sweep/index.ts'
)
const { notifyOperator } = await import('../../supabase/functions/_shared/operator-notify.ts')
const { resolveLlmKey } = await import('../../supabase/functions/_shared/byok.ts')
const { handleDsarErase, handleDsarExport } = await import('../../supabase/functions/api/routes/dsar-actions.ts')
const { canManageProjectSdkConfig } = await import('../../supabase/functions/api/helpers.ts')

beforeEach(() => {
  envVars = {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  stubDeno()
})

const PROJECT = '6e7e0c3a-a777-4f1e-a699-6515993cf3bd'
const NOW = 1_800_000_000
function tokenFor(payload: Record<string, unknown>): string {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b({ alg: 'HS256' })}.${b(payload)}.sig`
}
const claims = (purpose: string) => ({ projectId: PROJECT, sub: 'user-42', purpose, iat: NOW, exp: NOW + 60 })

function tokenDeps(calls: string[]) {
  return {
    db: {
      rpc: async (name: string) => {
        calls.push(`rpc:${name}`)
        if (name === 'scoped_rate_limit_claim') return { data: null, error: null }
        if (name === 'erase_subject_targets') return { data: [], error: null }
        if (name === 'erase_subject_extras') return { data: {}, error: null }
        return { data: { reports: 0 }, error: null }
      },
    } as never,
    nowSecs: () => NOW,
    loadSecret: async () => 'secret',
    verify: async (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()),
    deleteObject: async () => {},
    deleteTraces: async () => ({ submitted: 0, status: 'nothing_to_delete' as const }),
  }
}

describe('G-07 signed subject export', () => {
  it('an export token exports; the same token cannot erase', async () => {
    const calls: string[] = []
    const exp = vi.fn(async () => ({ reports: [{ id: 'r1' }], screenshots: [] }))
    const r = await exportSubject(tokenFor(claims('export-subject')), { ...tokenDeps(calls), exportSubject: exp })
    expect(r).toMatchObject({ status: 200, body: { ok: true, data: { reports: [{ id: 'r1' }] } } })
    expect(exp).toHaveBeenCalledWith(expect.anything(), PROJECT, 'user-42')

    const erase = await eraseSubject(tokenFor(claims('export-subject')), tokenDeps(calls))
    expect(erase).toMatchObject({ status: 403, body: { error: { code: 'ERASE_PURPOSE_REQUIRED' } } })
    expect(calls).not.toContain('rpc:erase_subject')
  })

  it('an erase token or an identity token cannot export', async () => {
    const calls: string[] = []
    const exp = vi.fn()
    for (const t of [tokenFor(claims('erase-subject')), tokenFor({ ...claims('x'), purpose: undefined })]) {
      const r = await exportSubject(t, { ...tokenDeps(calls), exportSubject: exp })
      expect(r).toMatchObject({ status: 403, body: { error: { code: 'ERASE_PURPOSE_REQUIRED' } } })
    }
    expect(exp).not.toHaveBeenCalled()
  })

  it('replaces stored paths with one-hour signed links; BYO paths get a note, not a URL', async () => {
    const db = {
      rpc: async () => ({
        data: {
          reports: [{ id: 'r1' }],
          screenshot_paths: [
            { report_id: 'r1', path: `storage://supabase/screenshots/${PROJECT}/r1.png` },
            { report_id: 'r2', path: `storage://s3/their-bucket/${PROJECT}/r2.png` },
          ],
        },
        error: null,
      }),
      storage: { from: () => ({ createSignedUrl: async (key: string, ttl: number) => ({ data: { signedUrl: `https://x/${key}?ttl=${ttl}` }, error: null }) }) },
      // The asks for changes on these reports (MB-007): none here.
      from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
    }
    const out = await exportSubjectData(db as never, PROJECT, 'user-42')
    expect(out).not.toHaveProperty('screenshot_paths')
    expect(out.screenshots).toEqual([
      { report_id: 'r1', url: `https://x/${PROJECT}/r1.png?ttl=3600`, expires_in: 3600 },
      { report_id: 'r2', url: null, expires_in: null, note: expect.stringContaining('own bucket') },
    ])
  })
})

describe('G-13 Langfuse trace deletion', () => {
  it('does nothing without platform keys (nothing was traced)', async () => {
    const fetchImpl = vi.fn()
    expect(await deleteLangfuseTraces(['t1'], { get: () => undefined, fetchImpl })).toEqual({ submitted: 0, status: 'not_configured' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('sends DELETE /api/public/traces in batches of 1000 to the configured host', async () => {
    const env: Record<string, string> = { LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk', LANGFUSE_BASE_URL: 'https://jp.cloud.langfuse.com/' }
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const ids = Array.from({ length: 1500 }, (_, i) => `t${i}`)
    const out = await deleteLangfuseTraces([...ids, 't0', ''], { get: (k) => env[k], fetchImpl: fetchImpl as never })
    expect(out).toEqual({ submitted: 1500, status: 'deleted' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://jp.cloud.langfuse.com/api/public/traces')
    expect(init.method).toBe('DELETE')
    expect(JSON.parse(String(init.body)).traceIds).toHaveLength(1000)
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa('pk:sk')}`)
  })

  it('throws on a refused delete, so the ids stay queued and are tried again', async () => {
    const env: Record<string, string> = { LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' }
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 403 }))
    await expect(deleteLangfuseTraces(['t1'], { get: (k) => env[k], fetchImpl: fetchImpl as never })).rejects.toThrow(/403/)
  })

  it('gives up on a server that never answers', async () => {
    const env: Record<string, string> = { LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' }
    const silent = (_u: string, init: RequestInit) => new Promise<Response>((_ok, no) => init.signal?.addEventListener('abort', () => no(init.signal!.reason)))
    await expect(deleteLangfuseTraces(['t1'], { get: (k) => env[k], fetchImpl: silent as never, timeoutMs: 20 })).rejects.toThrow(/timeout/i)
  })
})

describe('G-03 first report is kept for a limited time', () => {
  const now = new Date('2026-12-02T00:00:00Z')
  it(`keeps it while younger than ${FIRST_REPORT_KEEP_DAYS} days, then lets it go`, () => {
    const day = 86_400_000
    expect(firstReportKeepExpired(new Date(now.getTime() - 10 * day).toISOString(), now)).toBe(false)
    expect(firstReportKeepExpired(new Date(now.getTime() - (FIRST_REPORT_KEEP_DAYS + 1) * day).toISOString(), now)).toBe(true)
    expect(firstReportKeepExpired(undefined, now)).toBe(true)
  })
})

describe('G-12 operational logs get a default window', () => {
  // returns() answers a select with `rows`; awaiting the chain (a delete or
  // an update without returns) answers { error: null }.
  class Q {
    ops: string[] = []
    constructor(readonly table: string, private readonly rows: unknown[]) {}
    select(c?: string) { this.ops.push(`select:${c ?? ''}`); return this }
    eq(c: string, v: unknown) { this.ops.push(`eq:${c}=${String(v)}`); return this }
    lt(c: string) { this.ops.push(`lt:${c}`); return this }
    is(c: string) { this.ops.push(`is:${c}`); return this }
    not(c: string, op: string, v: unknown) { this.ops.push(`not:${c}.${op}.${String(v)}`); return this }
    order() { return this }
    limit() { return this }
    update(v: unknown) { this.ops.push(`update:${JSON.stringify(v)}`); return this }
    delete() { this.ops.push('delete'); return this }
    inserted: unknown = null
    insert(v: unknown) { this.ops.push('insert'); this.inserted = v; return this }
    in(_c: string, v: unknown[]) { this.ops.push(`in:${(v as string[]).join(',')}`); return this }
    async returns() { return { data: this.rows, error: null } }
    then(res: (v: unknown) => unknown) { return Promise.resolve({ data: null, error: null }).then(res) }
  }

  it('deletes old llm_invocations only where no policy is saved, fix_events everywhere, and never under legal hold', async () => {
    const queries: Q[] = []
    const rowsFor: Record<string, unknown[]> = {
      projects: [{ id: 'free' }, { id: 'pol' }, { id: 'held' }],
      project_retention_policies: [{ project_id: 'pol', legal_hold: false }, { project_id: 'held', legal_hold: true }],
      voice_intake_sessions: [{ id: 'v1', project_id: 'free' }],
      llm_invocations: [{ id: 'old-call' }],
      fix_events: [{ id: 'old-event' }],
    }
    const db = {
      from: (table: string) => {
        const q = new Q(table, rowsFor[table] ?? [])
        queries.push(q)
        return q
      },
    }
    const out = await sweepOperationalLogs(db as never, new Date('2026-12-02T00:00:00Z'))
    const touched = (table: string) =>
      queries.filter((q) => q.table === table && q.ops.some((o) => o.startsWith('eq:project_id='))).map((q) => q.ops.find((o) => o.startsWith('eq:project_id='))!.slice('eq:project_id='.length))
    expect(touched('llm_invocations')).toEqual(['free'])
    expect([...new Set(touched('fix_events'))]).toEqual(['free', 'pol'])
    // What people asked to change (MB-007): words a legal hold kept are erased once there is no hold, never during one.
    const due = queries.filter((q) => q.table === 'fix_change_requests' && q.ops.includes('eq:erase_due=true'))
    expect(due.map((q) => q.ops.find((o) => o.startsWith('eq:project_id='))!.slice('eq:project_id='.length))).toEqual(['free', 'pol'])
    expect(due.every((q) => q.ops[0]!.startsWith('update:{"body":null,"reason":null'))).toBe(true)
    expect([...new Set(touched('fix_change_requests'))]).toEqual(['free', 'pol'])
    const voice = queries.find((q) => q.table === 'voice_intake_sessions')!
    expect(voice.ops).toContain('update:{"transcript":null,"summary":null}')
    expect(voice.ops).toContain('not:project_id.in.(held)')
    expect(out.voice_transcripts_cleared).toBe(1)
    // audit_logs is only ever written to: one row per project where something went.
    const audits = queries.filter((q) => q.table === 'audit_logs')
    expect(audits.every((q) => q.ops.length === 1 && q.ops[0] === 'insert')).toBe(true)
    const rows = audits.map((q) => q.inserted as { project_id: string; action: string; actor_type: string; metadata: Record<string, unknown> })
    expect(rows.map((r) => r.project_id).sort()).toEqual(['free', 'pol'])
    expect(rows.every((r) => r.action === 'retention.ops_logs' && r.actor_type === 'system')).toBe(true)
    expect(rows.find((r) => r.project_id === 'free')!.metadata).toMatchObject({
      llm_invocations_deleted: 1, fix_events_deleted: 1, voice_transcripts_cleared: 1, retention_days: 400, outcome: 'swept',
    })
    expect(rows.find((r) => r.project_id === 'pol')!.metadata).toMatchObject({ llm_invocations_deleted: 0, fix_events_deleted: 1 })
    expect(DEFAULT_LOG_RETENTION_DAYS).toBe(400)
  })
})

describe('SP-1 Discord gets no personal text', () => {
  it('a notice with a Slack-safe override reaches Discord as title, id and link only', async () => {
    envVars = { OPERATOR_DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/x' }
    const fetchMock = vi.fn(async () => new Response('', { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    await notifyOperator({
      title: 'Support ticket',
      body: '*Refund please*\n\nMy name is Alex and my phone is 555-0100',
      level: 'warn',
      fields: [{ label: 'From', value: 'alex@example.com' }],
      footer: 'ticket: 1234',
      url: 'https://console.example/support/1234',
      category: 'alerts',
      slack: { body: 'Someone opened a support ticket.' },
    })
    const discord = fetchMock.mock.calls.find((c) => String(c[0]).includes('discord.com'))
    expect(discord).toBeDefined()
    const sent = String((discord as unknown as [string, RequestInit])[1].body)
    expect(sent).not.toMatch(/Alex|555-0100|alex@example\.com|Refund/)
    const embed = JSON.parse(sent).embeds[0]
    expect(embed).toMatchObject({ title: expect.stringContaining('Support ticket'), url: 'https://console.example/support/1234', footer: { text: 'ticket: 1234' } })
    expect(embed.fields).toBeUndefined()
  })
})

describe('SP-6 Cursor never falls back to a platform key', () => {
  it('a project without its own Cursor key gets none, even with CURSOR_API_KEY set', async () => {
    envVars = { CURSOR_API_KEY: 'platform-cursor-key', OPENAI_API_KEY: 'platform-openai' }
    const b: Record<string, unknown> = {}
    Object.assign(b, {
      select: () => b, eq: () => b, in: () => b, order: () => b, or: () => b, is: () => b, update: () => b,
      single: () => Promise.resolve({ data: null, error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      then: (res: (v: unknown) => void) => res({ data: [], error: null }),
    })
    const db = { from: () => b, rpc: async () => ({ data: null, error: null }) }
    expect(await resolveLlmKey(db as never, PROJECT, 'cursor')).toBeNull()
    // Other providers keep their documented platform fallback.
    expect(await resolveLlmKey(db as never, PROJECT, 'openai')).toMatchObject({ source: 'env' })
  })
})

describe('G-14 console DSAR buttons', () => {
  function ctx(id: string, body: unknown = {}, user = 'owner-1') {
    const res: { status?: number; body?: unknown } = {}
    return {
      res,
      c: {
        get: (k: string) => (k === 'userId' ? user : undefined),
        req: { param: () => id, json: async () => body, header: () => undefined },
        json: (b: unknown, s = 200) => ((res.body = b), (res.status = s), new Response(JSON.stringify(b), { status: s })),
      } as never,
    }
  }
  function db(row: Record<string, unknown> | null, auditError: { message: string } | null = null) {
    const writes: string[] = []
    const chain = (table: string): Record<string, unknown> => {
      const b: Record<string, unknown> = {}
      Object.assign(b, {
        select: () => b, eq: () => b,
        maybeSingle: async () => ({ data: row, error: null }),
        insert: (v: unknown) => { writes.push(`${table}:insert:${JSON.stringify(v).slice(0, 400)}`); return Object.assign(Promise.resolve({ error: table === 'audit_logs' ? auditError : null }), { select: () => ({ single: async () => ({ data: { id: 'a1' }, error: auditError }) }) }) },
        update: (v: unknown) => { writes.push(`${table}:update:${JSON.stringify(v)}`); return b },
        then: (r: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(r),
      })
      return b
    }
    return { writes, db: { from: (t: string) => chain(t), rpc: async () => ({ data: null, error: null }) } as never }
  }
  const request = { id: 'd1', project_id: PROJECT, request_type: 'deletion', subject_id: 'user-42', status: 'in_progress' }

  // canManage stands in for canManageProjectSdkConfig: owner or admin of that exact project.
  const adminOf = (projectId: string) => async (_db: unknown, p: string) => p === projectId
  const OTHER = '00000000-0000-0000-0000-0000000000b2'

  it('refuses a project member who is not an owner or admin (403)', async () => {
    const { db: d, writes } = db(request)
    const exportSubject = vi.fn()
    const erase = vi.fn()
    const ex = ctx('d1')
    await handleDsarExport(ex.c, { db: d, canManage: async () => false, exportSubject, erase })
    expect(ex.res).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } })
    const er = ctx('d1', { confirm: 'user-42' })
    await handleDsarErase(er.c, { db: d, canManage: async () => false, exportSubject, erase })
    expect(er.res.status).toBe(403)
    expect(exportSubject).not.toHaveBeenCalled()
    expect(erase).not.toHaveBeenCalled()
    expect(writes).toEqual([])
  })

  it('refuses an admin of a different project (403)', async () => {
    const { db: d } = db(request)
    const exportSubject = vi.fn()
    const erase = vi.fn()
    const ex = ctx('d1')
    await handleDsarExport(ex.c, { db: d, canManage: adminOf(OTHER), exportSubject, erase })
    expect(ex.res.status).toBe(403)
    const er = ctx('d1', { confirm: 'user-42' })
    await handleDsarErase(er.c, { db: d, canManage: adminOf(OTHER), exportSubject, erase })
    expect(er.res.status).toBe(403)
    expect(exportSubject).not.toHaveBeenCalled()
    expect(erase).not.toHaveBeenCalled()
  })

  it('lets an admin of the project export, audited first', async () => {
    const { db: d, writes } = db(request)
    const exportSubject = vi.fn(async () => ({ reports: [] }))
    const ex = ctx('d1')
    await handleDsarExport(ex.c, { db: d, canManage: adminOf(PROJECT), exportSubject, erase: vi.fn() })
    expect(ex.res.status).toBe(200)
    expect(exportSubject).toHaveBeenCalledWith(d, PROJECT, 'user-42')
    expect(writes[0]).toMatch(/^audit_logs:insert:.*compliance.dsar.exported/)
  })

  it('uses the real role check: org member 403, admin of another org 403, an app-row admin not on the team 403, org admin ok', async () => {
    // projects / organization_members / project_members, as canManageProjectSdkConfig reads them.
    const roles = {
      projects: [{ id: PROJECT, owner_id: 'founder', organization_id: 'org-a' }],
      organization_members: [
        { organization_id: 'org-a', user_id: 'member-a', role: 'member' },
        { organization_id: 'org-a', user_id: 'admin-a', role: 'admin' },
        { organization_id: 'org-b', user_id: 'admin-b', role: 'admin' },
      ],
      project_members: [{ project_id: PROJECT, user_id: 'proj-admin', role: 'admin' }],
    } as Record<string, Array<Record<string, unknown>>>
    const roleDb = {
      from: (table: string) => {
        const eqs: Array<[string, unknown]> = []
        let allowed: unknown[] | null = null
        const b = {
          select: () => b,
          eq: (c: string, v: unknown) => (eqs.push([c, v]), b),
          in: (_c: string, v: unknown[]) => ((allowed = v), b),
          maybeSingle: async () => ({
            data: (roles[table] ?? []).find((r) => eqs.every(([c, v]) => r[c === 'id' ? 'id' : c] === v) && (!allowed || allowed.includes(r.role))) ?? null,
            error: null,
          }),
        }
        return b
      },
    }
    const canManage = (_db: unknown, p: string, u: string) => canManageProjectSdkConfig(roleDb as never, p, u)
    const statusFor = async (user: string) => {
      const { db: d } = db(request)
      const { c, res } = ctx('d1', {}, user)
      await handleDsarExport(c, { db: d, canManage, exportSubject: vi.fn(async () => ({})), erase: vi.fn() })
      return res.status
    }
    expect(await statusFor('member-a')).toBe(403)
    expect(await statusFor('admin-b')).toBe(403)
    expect(await statusFor('stranger')).toBe(403)
    expect(await statusFor('admin-a')).toBe(200)
    // Security review r5 (the guest rule): an admin row on the app without being on its team changes
    // nothing, a subject's data included. Production has no such row (every app row's user is on
    // the team with an equal or higher role, 2026-12-10).
    expect(await statusFor('proj-admin')).toBe(403)
    expect(await statusFor('founder')).toBe(200)
  })

  it('answers 404 for a request that does not exist', async () => {
    const { db: d } = db(null)
    const { c, res } = ctx('missing')
    await handleDsarExport(c, { db: d, canManage: async () => true, exportSubject: vi.fn(), erase: vi.fn() })
    expect(res.status).toBe(404)
  })

  it('needs the subject user id', async () => {
    const { db: d } = db({ ...request, subject_id: null })
    const { c, res } = ctx('d1')
    await handleDsarExport(c, { db: d, canManage: async () => true, exportSubject: vi.fn(), erase: vi.fn() })
    expect(res).toMatchObject({ status: 422, body: { error: { code: 'SUBJECT_ID_REQUIRED' } } })
  })

  it('erase needs the typed user id, then erases and marks the request completed', async () => {
    const { db: d, writes } = db(request)
    const erase = vi.fn(async () => ({ status: 200 as const, body: { ok: true as const, data: { erased: {}, screenshots_deleted: 0, voice_audio_deleted: 0, complete: true, traces: { submitted: 0, pending: 0, status: 'nothing_to_delete' as const } } } }))
    const wrong = ctx('d1', { confirm: 'someone-else' })
    await handleDsarErase(wrong.c, { db: d, canManage: adminOf(PROJECT), exportSubject: vi.fn(), erase })
    expect(wrong.res).toMatchObject({ status: 400, body: { error: { code: 'CONFIRM_REQUIRED' } } })
    expect(erase).not.toHaveBeenCalled()

    const right = ctx('d1', { confirm: 'user-42' })
    await handleDsarErase(right.c, { db: d, canManage: adminOf(PROJECT), exportSubject: vi.fn(), erase })
    expect(right.res.status).toBe(200)
    expect(erase).toHaveBeenCalledWith(d, PROJECT, 'user-42', false, expect.anything(), { source: 'console', requestId: 'd1' })
    expect(writes.findIndex((w) => w.startsWith('audit_logs:insert'))).toBeLessThan(writes.findIndex((w) => w.startsWith('data_subject_requests:update')))
    expect(writes.some((w) => w.includes('"status":"completed"'))).toBe(true)
  })

  it('a trace still waiting: the answer says so, and the request is not marked completed', async () => {
    const { db: d, writes } = db(request)
    const erase = vi.fn(async () => ({ status: 200 as const, body: { ok: true as const, data: { erased: {}, screenshots_deleted: 0, voice_audio_deleted: 0, complete: false, message: 'Deleted; 1 AI trace is still waiting to be deleted', traces: { submitted: 0, pending: 1, status: 'pending' as const } } } }))
    const x = ctx('d1', { confirm: 'user-42' })
    await handleDsarErase(x.c, { db: d, canManage: adminOf(PROJECT), exportSubject: vi.fn(), erase })
    expect(x.res).toMatchObject({ status: 200, body: { data: { complete: false, message: 'Deleted; 1 AI trace is still waiting to be deleted' } } })
    expect(writes.some((w) => w.includes('"status":"completed"'))).toBe(false)
    expect(writes.some((w) => w.includes('"status":"in_progress"') && w.includes('"erased_at"'))).toBe(true)
  })

  it('a waiting request erases the identity too when that was asked, and keeps waiting while another hold keeps it', async () => {
    const answer = (identity: unknown) => vi.fn(async () => ({ status: 200 as const, body: { ok: true as const, data: { erased: { identity }, screenshots_deleted: 0, voice_audio_deleted: 0, complete: true, traces: { submitted: 0, pending: 0, status: 'nothing_to_delete' as const } } } }))
    for (const [identity, completed] of [['kept: legal hold on another app', false], [{ end_users: 1 }, true]] as const) {
      const { db: d, writes } = db({ ...request, status: 'waiting_legal_hold', source: 'person' } as never)
      const erase = answer(identity)
      const x = ctx('d1', { confirm: 'user-42' })
      await handleDsarErase(x.c, { db: d, canManage: adminOf(PROJECT), exportSubject: vi.fn(), erase })
      expect(x.res.status).toBe(200)
      expect((erase.mock.calls as unknown[][])[0][3]).toBe(true)
      expect(writes.some((w) => w.includes('"status":"completed"'))).toBe(completed)
    }
  })

  it('erase anyway under a legal hold needs a reason of 10 characters, audits it first, and passes it on', async () => {
    const { db: d, writes } = db(request)
    const erase = vi.fn(async () => ({ status: 200 as const, body: { ok: true as const, data: { erased: {}, screenshots_deleted: 0, voice_audio_deleted: 0, complete: true, traces: { submitted: 0, pending: 0, status: 'nothing_to_delete' as const } } } }))
    const short = ctx('d1', { confirm: 'user-42', erase_despite_hold_reason: 'too short' })
    await handleDsarErase(short.c, { db: d, canManage: adminOf(PROJECT), exportSubject: vi.fn(), erase })
    expect(short.res).toMatchObject({ status: 400, body: { error: { code: 'REASON_TOO_SHORT' } } })
    expect(erase).not.toHaveBeenCalled()

    const ok = ctx('d1', { confirm: 'user-42', erase_despite_hold_reason: '  The court released the hold for this person.  ' })
    await handleDsarErase(ok.c, { db: d, canManage: adminOf(PROJECT), exportSubject: vi.fn(), erase })
    expect(erase).toHaveBeenCalledWith(d, PROJECT, 'user-42', false, expect.anything(), {
      source: 'console',
      requestId: 'd1',
      despiteHold: { reason: 'The court released the hold for this person.' },
    })
    const audit = writes.find((w) => w.startsWith('audit_logs:insert')) ?? ''
    expect(audit).toContain('compliance.dsar.erased_despite_hold')
    expect(audit).toContain('The court released the hold')
  })
})
