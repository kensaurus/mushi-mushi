/**
 * FILE: prompt-lab-governance-routes.test.ts
 * PURPOSE: Prompt Lab writes (ADR 0089) through the real handlers on an
 *          in-memory database:
 *            - only owners and admins may create, edit, approve, archive or
 *              dismiss;
 *            - an edit saves a NEW version (parent kept, 0% traffic); the
 *              edited row never changes;
 *            - more exposure (traffic up, activate) goes through the
 *              approve_prompt_rollout RPC and is never written directly;
 *              less exposure is written directly and audited;
 *            - a new version cannot be created with traffic;
 *            - delete archives instead of removing the row.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

const state = vi.hoisted(() => ({
  db: null as unknown,
  role: 'admin' as 'owner' | 'admin' | 'member',
  audit: [] as Array<{ action: string; resourceId: string; metadata: Record<string, unknown> }>,
}))

const P = '1000000a-0000-4000-8000-000000000000'
const USER = '2000000a-0000-4000-8000-000000000000'

vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', '2000000a-0000-4000-8000-000000000000')
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({
  logAudit: async (_db: unknown, _p: string, _u: string, action: string, _t: string, resourceId: string, metadata: Record<string, unknown>) => {
    state.audit.push({ action, resourceId, metadata })
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  callerProjectIds: async () => ['1000000a-0000-4000-8000-000000000000'],
  callerReachableProjectIds: async () => ['1000000a-0000-4000-8000-000000000000'],
}))
vi.mock('../../supabase/functions/api/helpers.ts', () => ({
  projectConfigDenied: async (c: { json: (b: unknown, s: number) => Response }) =>
    state.role === 'member'
      ? c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only project owners and admins can change prompts.' } }, 403)
      : null,
}))

type Routes = typeof import('../../supabase/functions/api/routes/prompt-lab.ts')
type GovernanceRoutes = typeof import('../../supabase/functions/api/routes/prompt-lab-governance.ts')
let routes: Routes
let governance: GovernanceRoutes
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  routes = await import('../../supabase/functions/api/routes/prompt-lab.ts')
  // Served by api-loop in production (api forwards the paths); one app here.
  governance = await import('../../supabase/functions/api/routes/prompt-lab-governance.ts')
})

function version(over: Partial<Row> = {}): Row {
  return {
    id: 'v-cand',
    project_id: P,
    stage: 'stage2',
    version: 'v2',
    prompt_template: 'ORIGINAL',
    judge_rubric: null,
    content_hash: 'hash-original',
    parent_version_id: null,
    is_active: false,
    is_candidate: true,
    traffic_percentage: 0,
    rollout_canary_pct: 0,
    rollout_approved_at: null,
    archived_at: null,
    created_at: '2026-12-01T00:00:00Z',
    ...over,
  }
}

let rpcResult: { data?: unknown; error?: { code: string; message: string } | null }

function seed(rows: Row[], extra: Record<string, Row[]> = {}) {
  rpcResult = { data: { ok: true }, error: null }
  state.db = makeFakeDb(
    { prompt_versions: rows, prompt_promotion_proposals: [], ...extra },
    {
      autoId: true,
      uniques: { prompt_versions: ['project_id', 'stage', 'version'] },
      rpc: (fn) => (fn === 'approve_prompt_rollout' ? rpcResult.data : null),
      rpcError: (fn) => (fn === 'approve_prompt_rollout' ? rpcResult.error ?? null : null),
    },
  )
}

const db = () => state.db as FakeDb

function app() {
  const a = new Hono()
  routes.registerPromptLabRoutes(a as never)
  governance.registerPromptGovernanceRoutes(a as never)
  return a
}

async function call(method: string, path: string, body?: unknown) {
  const res = await app().request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } } }
}

const rows = () => db().tables.prompt_versions as Row[]
const approveCalls = () => db().rpcCalls.filter((c) => c.fn === 'approve_prompt_rollout')

beforeEach(() => {
  state.role = 'admin'
  state.audit = []
})

describe('Prompt Lab writes need an owner or admin', () => {
  it('a member cannot create, edit, change traffic, archive or dismiss', async () => {
    seed([version()], { prompt_promotion_proposals: [{ id: 'prop-1', project_id: P, stage: 'stage2', candidate_version_id: 'v-cand', status: 'open' }] })
    state.role = 'member'
    expect((await call('POST', '/v1/admin/prompt-lab/prompts', { stage: 'stage2', version: 'v9', promptTemplate: 'X' })).status).toBe(403)
    expect((await call('PATCH', '/v1/admin/prompt-lab/prompts/v-cand', { promptTemplate: 'CHANGED' })).status).toBe(403)
    expect((await call('PATCH', '/v1/admin/prompt-lab/prompts/v-cand', { trafficPercentage: 50 })).status).toBe(403)
    expect((await call('DELETE', '/v1/admin/prompt-lab/prompts/v-cand')).status).toBe(403)
    expect((await call('POST', '/v1/admin/prompt-lab/proposals/prop-1/dismiss')).status).toBe(403)
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ prompt_template: 'ORIGINAL', traffic_percentage: 0, archived_at: null })
    expect(approveCalls()).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })
})

describe('versions never change in place', () => {
  it('an edit saves a new version at 0% and leaves the edited row as it was', async () => {
    seed([version({ traffic_percentage: 10, rollout_approved_at: '2026-12-01T00:00:00Z' })])
    const r = await call('PATCH', '/v1/admin/prompt-lab/prompts/v-cand', { promptTemplate: 'CHANGED' })
    expect(r.status).toBe(200)
    expect(r.json.data).toMatchObject({ newVersion: true })
    const [orig, created] = rows()
    expect(orig).toMatchObject({ id: 'v-cand', prompt_template: 'ORIGINAL', traffic_percentage: 10 })
    expect(created).toMatchObject({ prompt_template: 'CHANGED', parent_version_id: 'v-cand', traffic_percentage: 0, is_active: false, is_candidate: true })
    expect(String(created!.version)).toMatch(/^v2-edit-\d{14}$/)
    expect(state.audit.map((a) => a.action)).toEqual(['prompt.version_created'])
  })

  it('a new version cannot be created with traffic', async () => {
    seed([])
    const r = await call('POST', '/v1/admin/prompt-lab/prompts', { stage: 'stage2', version: 'v9', promptTemplate: 'X', trafficPercentage: 20 })
    expect(r.status).toBe(409)
    expect(r.json.error?.code).toBe('NEEDS_APPROVAL')
    expect(rows()).toHaveLength(0)
  })

  it('delete archives the row instead of removing it', async () => {
    seed([version({ traffic_percentage: 10 })])
    expect((await call('DELETE', '/v1/admin/prompt-lab/prompts/v-cand')).status).toBe(200)
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ is_candidate: false, traffic_percentage: 0 })
    expect(rows()[0]!.archived_at).toBeTruthy()
    expect(state.audit.map((a) => a.action)).toEqual(['prompt.archived'])
  })
})

describe('more exposure goes through approval', () => {
  it('raising traffic calls approve_prompt_rollout and never writes the row', async () => {
    seed([version()])
    const r = await call('PATCH', '/v1/admin/prompt-lab/prompts/v-cand', { trafficPercentage: 10, evalRunId: 'run-1' })
    expect(r.status).toBe(200)
    expect(approveCalls()).toEqual([
      {
        fn: 'approve_prompt_rollout',
        args: {
          p_prompt_version_id: 'v-cand',
          p_actor_id: USER,
          p_action: 'traffic',
          p_traffic_pct: 10,
          p_eval_run_id: 'run-1',
          p_override_reason: null,
          p_proposal_id: null,
        },
      },
    ])
    expect(rows()[0]).toMatchObject({ traffic_percentage: 0, rollout_approved_at: null })
  })

  it('activating calls approve_prompt_rollout with activate', async () => {
    seed([version()])
    await call('PATCH', '/v1/admin/prompt-lab/prompts/v-cand', { isActive: true })
    expect(approveCalls()[0]?.args).toMatchObject({ p_action: 'activate', p_traffic_pct: null })
    expect(rows()[0]).toMatchObject({ is_active: false })
  })

  it('a refusal from the database is passed on in its own words', async () => {
    seed([version()])
    rpcResult = { data: null, error: { code: '42501', message: 'No passing golden-set check for this version. An owner can approve with a written reason.' } }
    const r = await call('POST', '/v1/admin/prompt-lab/prompts/v-cand/approve', { action: 'traffic', trafficPercentage: 10 })
    expect(r.status).toBe(403)
    expect(r.json.error?.code).toBe('NEEDS_APPROVAL')
    rpcResult = { data: null, error: { code: '22023', message: 'Run the golden-set check again: the version in use changed.' } }
    expect((await call('POST', '/v1/admin/prompt-lab/prompts/v-cand/approve', { action: 'activate' })).status).toBe(409)
  })

  it('lowering traffic is written directly and audited', async () => {
    seed([version({ traffic_percentage: 30, rollout_approved_at: '2026-12-01T00:00:00Z' })])
    expect((await call('PATCH', '/v1/admin/prompt-lab/prompts/v-cand', { trafficPercentage: 0 })).status).toBe(200)
    expect(approveCalls()).toHaveLength(0)
    expect(rows()[0]).toMatchObject({ traffic_percentage: 0 })
    expect(state.audit).toEqual([
      expect.objectContaining({ action: 'prompt.traffic_reduced', resourceId: 'v-cand', metadata: expect.objectContaining({ traffic_from: 30, traffic_percentage: 0 }) }),
    ])
  })
})

describe('proposals', () => {
  it('an admin dismisses an open proposal, and it is audited', async () => {
    seed([version()], { prompt_promotion_proposals: [{ id: 'prop-1', project_id: P, stage: 'stage2', candidate_version_id: 'v-cand', status: 'open' }] })
    expect((await call('POST', '/v1/admin/prompt-lab/proposals/prop-1/dismiss')).status).toBe(200)
    expect((db().tables.prompt_promotion_proposals as Row[])[0]).toMatchObject({ status: 'dismissed', decided_by: USER })
    expect(state.audit.map((a) => a.action)).toEqual(['prompt.proposal_dismissed'])
  })
})
