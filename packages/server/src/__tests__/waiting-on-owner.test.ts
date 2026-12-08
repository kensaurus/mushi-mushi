/**
 * "Waiting on the owner" (lost-bugs gap 12, 2026-12-06): one bug, held by a person, is never
 * retried on its own: no automatic cloud fix starts it, and a lane does not pick it from its
 * ranked list (work-routes.test.ts). A person sets and clears it on the report.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { decideAutomaticFixGate } from '../../supabase/functions/_shared/autofix-brakes.ts'
import { strataMap } from '../../supabase/functions/_shared/fix-outcome-strata.ts'
import { CERTIFIED_KINDS } from './__stubs__/certified-strata.ts'
import {
  WAITING_ON_OWNER_REASON,
  parseWaitingOnOwnerUpdate,
  waitingOnOwner,
  withWaitingOnOwner,
} from '../../supabase/functions/_shared/waiting-on-owner.ts'

const P = '1000000e-0000-4000-8000-000000000001'
const REPORT = '2000000e-0000-4000-8000-000000000001'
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
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', owner_id: USER }],
    reports: [
      { id: REPORT, project_id: P, source: 'widget', status: 'classified', reporter_token_hash: 'rk1_person', custom_metadata: { sentry: { id: 'keep-me' } }, created_at: '2026-12-01T00:00:00Z' },
    ],
  })
  db.rpc = (fn: string, args?: Record<string, unknown>) => {
    const owner = fn === 'project_access_role' && db.table('projects').some((p) => p.id === args?.p_project_id && p.owner_id === args?.p_user_id)
    const rpcResult = { data: owner ? 'owner' : null, error: null }
    const pending = Promise.resolve(rpcResult) as Promise<typeof rpcResult> & { maybeSingle: () => Promise<typeof rpcResult> }
    pending.maybeSingle = () => Promise.resolve(rpcResult)
    return pending as never
  }
})

async function patch(body: unknown) {
  const res = await app.request(`/v1/admin/reports/${REPORT}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as { ok: boolean; error?: { code: string } } }
}
const meta = () => db.table('reports').find((r) => r.id === REPORT)!.custom_metadata as Record<string, unknown>

describe('waiting on the owner', () => {
  it('reads, sets and clears the hold, keeping every other metadata key', () => {
    expect(waitingOnOwner(null)).toBeNull()
    const set = withWaitingOnOwner({ sentry: 1 }, { set: true, reason: 'PayPay account step' }, USER, '2026-12-06T00:00:00Z')
    expect(waitingOnOwner(set)).toEqual({ since: '2026-12-06T00:00:00Z', by: USER, reason: 'PayPay account step' })
    expect(set.sentry).toBe(1)
    expect(withWaitingOnOwner(set, { set: false }, USER, 'x')).toEqual({ sentry: 1 })
    expect(parseWaitingOnOwnerUpdate(undefined)).toBeUndefined()
    expect(parseWaitingOnOwnerUpdate(null)).toEqual({ set: false })
    expect(parseWaitingOnOwnerUpdate({ reason: ' x ' })).toEqual({ set: true, reason: 'x' })
    expect(parseWaitingOnOwnerUpdate('yes')).toBe('invalid')
    expect(parseWaitingOnOwnerUpdate({ reason: 'x'.repeat(1001) })).toBe('invalid')
  })

  it('no automatic cloud fix starts a held bug, however sure Mushi is', () => {
    const report = { source: 'widget', proactive_trigger: null, confidence: 0.95 }
    // ADR 0134: its kind of report is certified, so only the owner's hold stops it.
    const strata = strataMap(CERTIFIED_KINDS as never)
    expect(decideAutomaticFixGate({ mode: 'confident', report, attempts: [], strata })).toEqual({ allowed: true })
    const held = { ...report, custom_metadata: { waiting_on_owner: { since: '2026-12-06T00:00:00Z', by: USER, reason: null } } }
    expect(decideAutomaticFixGate({ mode: 'confident', report: held as never, attempts: [] })).toEqual({ allowed: false, brake: 'autonomy', reason: WAITING_ON_OWNER_REASON })
  })

  it('a person sets it with a reason and clears it on the report; other metadata stays', async () => {
    const set = await patch({ waiting_on_owner: { reason: 'Only the owner can change the store setting' } })
    expect(set.status).toBe(200)
    expect(waitingOnOwner(meta())).toMatchObject({ by: USER, reason: 'Only the owner can change the store setting' })
    expect(meta().sentry).toEqual({ id: 'keep-me' })
    const cleared = await patch({ waiting_on_owner: null })
    expect(cleared.status).toBe(200)
    expect(waitingOnOwner(meta())).toBeNull()
    expect(meta().sentry).toEqual({ id: 'keep-me' })
    expect((await patch({ waiting_on_owner: 'yes' })).status).toBe(400)
  })
})
