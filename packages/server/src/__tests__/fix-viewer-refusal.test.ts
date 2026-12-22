/**
 * FILE: packages/server/src/__tests__/fix-viewer-refusal.test.ts
 * PURPOSE: A viewer may not start or cancel a fix (lead, 2026-12-18), the same as the hosted MCP and
 *          the Slack buttons: POST /v1/admin/fixes/dispatch, POST /v1/admin/fixes/dispatches/:id/cancel,
 *          POST /v1/a2a/tasks (dispatch_fix) and POST /v1/a2a/tasks/{id}:cancel answer 403 with a plain
 *          sentence. Owners, members and a project-bound key behave as before. A stream that
 *          reconnects with an event id from another fix replays this fix from its start.
 */
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const T = 'a0000000-0000-4000-8000-0000000000a1'
const P1 = 'b0000000-0000-4000-8000-000000000001'
const R1 = 'd0000000-0000-4000-8000-000000000001'
const JOB = 'e0000000-0000-4000-8000-000000000001'
const FA = 'f0000000-0000-4000-8000-00000000000a'
const FB = 'f0000000-0000-4000-8000-00000000000b'
const OWNER = 'c0000000-0000-4000-8000-000000000001'
const MEMBER = 'c0000000-0000-4000-8000-000000000002'
const TEAM_VIEWER = 'c0000000-0000-4000-8000-000000000003'
const APP_VIEWER = 'c0000000-0000-4000-8000-000000000004'
const STRANGER = 'c0000000-0000-4000-8000-000000000005'

type Who = 'owner' | 'member' | 'teamViewer' | 'appViewer' | 'teamViewerKey' | 'boundKey' | 'stranger'
const state = vi.hoisted(() => ({ db: null as unknown, who: 'owner' as string }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db, getUserClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[k] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/idempotency.ts', () => ({ withIdempotency: (_c: unknown, fn: () => Promise<Response>) => fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
  const pass = async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
    const who = state.who as Who
    const ids: Record<Who, string> = {
      owner: OWNER, member: MEMBER, teamViewer: TEAM_VIEWER, appViewer: APP_VIEWER, teamViewerKey: TEAM_VIEWER,
      // A key bound to the app acts as the app's owner (_shared/auth.ts).
      boundKey: OWNER, stranger: STRANGER,
    }
    c.set('userId', ids[who])
    if (who === 'teamViewerKey') {
      c.set('authMethod', 'apiKey')
      c.set('isOrgScopedKey', true)
      c.set('apiKeyId', 'k-viewer')
      c.set('apiKeyScopes', ['mcp:read', 'mcp:write', 'fixes:dispatch'])
    } else if (who === 'boundKey') {
      c.set('authMethod', 'apiKey')
      c.set('projectId', P1)
      c.set('apiKeyId', 'k-bound')
      c.set('apiKeyScopes', ['mcp:read', 'mcp:write', 'fixes:dispatch'])
    } else {
      c.set('authMethod', 'jwt')
    }
    await runForRequestMethod(c.req.method, next)
  }
  return { ...actual, jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireApiKeyScope: () => pass }
})

const VIEWER_SENTENCE = "Viewers can't start or cancel fixes. Ask an owner or member."

function seed(): FakeDb {
  const now = '2026-12-18T00:00:00Z'
  return makeFakeDb(
    {
      organizations: [{ id: T, name: 'Acme', slug: 'acme', owner_id: OWNER, is_personal: false, plan_id: 'pro', created_at: now }],
      organization_members: [
        { organization_id: T, user_id: OWNER, role: 'owner', created_at: now },
        { organization_id: T, user_id: MEMBER, role: 'member', created_at: now },
        { organization_id: T, user_id: TEAM_VIEWER, role: 'viewer', created_at: now },
      ],
      projects: [{ id: P1, name: 'App', slug: 'app', owner_id: OWNER, organization_id: T, created_at: now }],
      project_members: [{ project_id: P1, user_id: APP_VIEWER, role: 'viewer', invited_by: OWNER }],
      reports: [{ id: R1, project_id: P1, status: 'new', severity: 'high', summary: 'Broken', description: 'x', created_at: now }],
      fix_dispatch_jobs: [{ id: JOB, project_id: P1, report_id: R1, status: 'queued', fix_attempt_id: FA, created_at: now, dispatch_metadata: {} }],
      fix_attempts: [
        { id: FA, project_id: P1, report_id: R1, status: 'running', created_at: now },
        { id: FB, project_id: P1, report_id: R1, status: 'running', created_at: now },
      ],
      fix_events: [
        { id: 'e1000000-0000-4000-8000-000000000001', fix_attempt_id: FA, kind: 'step', status: 'ok', label: 'first', detail: null, at: '2026-12-18T00:00:01Z' },
        { id: 'e1000000-0000-4000-8000-000000000002', fix_attempt_id: FA, kind: 'step', status: 'ok', label: 'second', detail: null, at: '2026-12-18T00:00:02Z' },
        // Another fix, later than both: its id must not place this fix's replay.
        { id: 'e2000000-0000-4000-8000-000000000001', fix_attempt_id: FB, kind: 'step', status: 'ok', label: 'other', detail: null, at: '2026-12-18T09:00:00Z' },
      ],
    },
    { autoId: true },
  )
}

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  ;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = { waitUntil: () => {} }
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 599 }))
  const { registerFixDispatchRoutes } = await import('../../supabase/functions/api/routes/fix-dispatch.ts')
  const { registerA2ATaskRoutes } = await import('../../supabase/functions/api/routes/a2a-tasks.ts')
  app = new Hono()
  registerFixDispatchRoutes(app as never)
  registerA2ATaskRoutes(app as never)
})

let db: FakeDb
beforeEach(() => {
  db = seed()
  state.db = db
})

async function call(who: Who, method: string, path: string, body?: unknown) {
  state.who = who
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const json = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
  return { status: res.status, code: json?.error?.code, message: json?.error?.message }
}
const jobStatus = () => (db.table('fix_dispatch_jobs')[0] as { status: string }).status
const viewers: Who[] = ['teamViewer', 'appViewer', 'teamViewerKey']
const actors: Who[] = ['owner', 'member', 'boundKey']

const cancels = [
  ['the console cancel', `/v1/admin/fixes/dispatches/${JOB}/cancel`],
  ['the A2A cancel', `/v1/a2a/tasks/${JOB}:cancel`],
] as const

describe('cancelling a fix', () => {
  // mushi-report c87a84a3: the attempt kept reading as running, so the bug page stayed on Drafting.
  it("the console cancel closes the job's own attempt and no other", async () => {
    expect((await call('member', 'POST', cancels[0][1])).status).toBe(200)
    const status = (id: string) => db.table('fix_attempts').find((a) => a.id === id)?.status
    expect(status(FA)).toBe('cancelled')
    expect(status(FB)).toBe('running')
    // A second press names the same job, which has ended: nothing else is stopped.
    expect(await call('member', 'POST', cancels[0][1])).toMatchObject({ status: 409, code: 'INVALID_STATE' })
    expect(status(FB)).toBe('running')
  })

  for (const [what, path] of cancels) {
    for (const who of viewers) {
      it(`${what}: a viewer (${who}) is refused with the plain sentence and nothing changes`, async () => {
        expect(await call(who, 'POST', path)).toEqual({ status: 403, code: 'FORBIDDEN', message: VIEWER_SENTENCE })
        expect(jobStatus()).toBe('queued')
      })
    }
    for (const who of actors) {
      it(`${what}: ${who} cancels as before`, async () => {
        expect((await call(who, 'POST', path)).status).toBe(200)
        expect(jobStatus()).toBe('cancelled')
      })
    }
    it(`${what}: someone with no access gets the old refusal, without the viewer sentence`, async () => {
      const out = await call('stranger', 'POST', path)
      expect(out).toMatchObject({ status: 403, code: 'FORBIDDEN' })
      expect(out.message).not.toBe(VIEWER_SENTENCE)
      expect(jobStatus()).toBe('queued')
    })
  }
})

const starts = [
  ['the console start', '/v1/admin/fixes/dispatch', { reportId: R1, projectId: P1 }],
  ['the A2A start', '/v1/a2a/tasks', { skill: 'dispatch_fix', input: { reportId: R1, projectId: P1 } }],
] as const

describe('starting a fix', () => {
  for (const [what, path, body] of starts) {
    for (const who of viewers) {
      it(`${what}: a viewer (${who}) is refused with the plain sentence and no job is queued`, async () => {
        expect(await call(who, 'POST', path, body)).toEqual({ status: 403, code: 'FORBIDDEN', message: VIEWER_SENTENCE })
        expect(db.table('fix_dispatch_jobs')).toHaveLength(1)
      })
    }
    for (const who of actors) {
      it(`${what}: ${who} is not refused for its role`, async () => {
        const out = await call(who, 'POST', path, body)
        expect(out.message ?? '').not.toBe(VIEWER_SENTENCE)
        expect(out.message ?? '').not.toBe('Not a member of this project')
      })
    }
  }
  it('the A2A skills that only read stay open to a viewer', async () => {
    const out = await call('teamViewer', 'POST', '/v1/a2a/tasks', { skill: 'classify_report', input: { reportId: R1, projectId: P1 } })
    expect(out.message ?? '').not.toBe(VIEWER_SENTENCE)
  })
})

describe('a stream that reconnects', () => {
  async function replayed(path: string, lastEventId: string): Promise<string[]> {
    state.who = 'owner'
    const res = await app.request(path, { headers: { 'last-event-id': lastEventId } })
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    let text = ''
    // The replay comes first, then the snapshot; read until the replay is surely through.
    for (let i = 0; i < 20 && !/event: (snapshot|task\.updated|status|RUN_STARTED|STATE_SNAPSHOT)/.test(text); i++) {
      const { value, done } = await reader.read()
      if (done) break
      text += new TextDecoder().decode(value)
    }
    await reader.cancel()
    return [...text.matchAll(/"label":"(\w+)"/g)].map((m) => m[1]!)
  }
  for (const path of [`/v1/admin/fixes/dispatch/${JOB}/stream`, `/v1/a2a/tasks/${JOB}:subscribe`]) {
    it(`${path}: an event id from another fix replays this fix from its start`, async () => {
      expect(await replayed(path, `${JOB}:fix:e2000000-0000-4000-8000-000000000001`)).toEqual(['first', 'second'])
    })
    it(`${path}: an event id of this fix replays what came after it`, async () => {
      expect(await replayed(path, `${JOB}:fix:e1000000-0000-4000-8000-000000000001`)).toEqual(['second'])
    })
  }
})
