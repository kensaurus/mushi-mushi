/**
 * FILE: owner-merges-only.test.ts
 * PURPOSE: "Only the owner merges" (project_settings.owner_merges_only, ADR 0088 amendment) on the
 *          settings and queue routes and in the queue worker. The two merge functions are covered in
 *          agent-account-merge.test.ts.
 *            - an owner or admin turns it on, an agent's account too (it only tightens);
 *            - only an owner turns it off, never an agent's account;
 *            - nothing joins the queue in such an app, and a row already there stops and says who merges;
 *            - a rule that cannot be read stops the tick without touching the rows.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-0000000000ae'
const FIX = '3000000f-0000-4000-8000-0000000000ae'
const USER = '2000000f-0000-4000-8000-0000000000ae'
const mocks = vi.hoisted(() => ({ role: 'owner' as string, agents: '', factors: [] as unknown[] }))
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: vi.fn(), keepAlive: <T,>(p: T) => p }))
vi.mock('../../supabase/functions/api/shared.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), userCanAccessProject: async () => ({ allowed: true, role: mocks.role }) }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_AGENT_USER_IDS' ? mocks.agents : undefined) } }
  const { registerMergeQueueRoutes } = await import('../../supabase/functions/api/routes/merge-queue.ts')
  app = new Hono()
  registerMergeQueueRoutes(app as never)
})
const seed = (on: boolean, state = 'queued') => {
  db = makeFakeDb({
    project_settings: [{ project_id: P, owner_merges_only: on }],
    fix_attempts: [{ id: FIX, project_id: P, pr_url: 'https://github.com/acme/app/pull/7', pr_number: 7, merged_at: null, pr_state: 'open' }],
    fix_merge_queue: [{ id: 'q1', fix_attempt_id: FIX, project_id: P, repo: 'acme/app', pr_number: 7, state, detail: null, queued_by: USER, queued_at: '2026-12-17T00:00:00Z', claimed_until: null, train_id: null, cursor_agent_id: null, local_claim_id: null }],
    setting_marks: [],
  }, { rpc: (fn) => (fn === 'person_factors' ? mocks.factors : null) })
}
beforeEach(() => {
  mocks.role = 'owner'
  mocks.agents = ''
  mocks.factors = []
})
const call = async (method: string, path: string, body: unknown) => {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}
const set = (ownerMergesOnly: unknown) => call('PUT', `/v1/admin/projects/${P}/release-settings`, { ownerMergesOnly })

describe('the setting', () => {
  it('an owner, an admin or an agent account turns it on; a member does not', async () => {
    for (const [role, agents, status] of [['owner', '', 200], ['admin', '', 200], ['owner', USER, 200], ['member', '', 403]] as const) {
      mocks.role = role
      mocks.agents = agents
      seed(false)
      expect((await set(true)).status, `${role} ${agents}`).toBe(status)
      expect(db.table('project_settings')[0]!.owner_merges_only).toBe(status === 200)
    }
    expect((await set('yes')).status).toBe(400)
  })
  it('only an owner turns it off, and never an agent account, whatever its role', async () => {
    for (const [role, agents, status, code] of [['admin', '', 403, 'FORBIDDEN'], ['owner', USER, 403, 'AGENT_ACCOUNT'], ['owner', '', 200, undefined]] as const) {
      mocks.role = role
      mocks.agents = agents
      seed(true)
      const res = await set(false)
      expect([res.status, res.json.error?.code], `${role} ${agents}`).toEqual([status, code])
      expect(db.table('project_settings')[0]!.owner_merges_only).toBe(status !== 200)
    }
    // With no authenticator set up it saves, and the mark says it was not checked.
    expect(db.table('setting_marks')).toEqual([expect.objectContaining({ key: 'owner_merges_only', to_value: false, proof_id: null, by_agent: false })])
  })

  it("an owner with an authenticator turns it off only with a fresh check for that change, once for the whole save", async () => {
    mocks.factors = [{ id: 'f1', type: 'totp', created_at: '2026-12-10T00:00:00Z', counts: true }]
    seed(true)
    const res = await call('PUT', `/v1/admin/projects/${P}/release-settings`, { ownerMergesOnly: false, mergeWithoutCi: true })
    expect(res.status).toBe(403)
    expect(res.json.error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', changes: [{ key: 'merge_without_ci', from: false, to: true }, { key: 'owner_merges_only', from: true, to: false }] })
    expect(db.table('project_settings')[0]!.owner_merges_only).toBe(true)
    // Tightening never asks.
    seed(false)
    expect((await set(true)).status).toBe(200)
  })
})

describe('the merge queue', () => {
  it('takes no fix of such an app, even from the owner, and says who merges', async () => {
    seed(true)
    db.tables.fix_merge_queue = []
    const res = await call('POST', '/v1/admin/merge-queue', { fixIds: [FIX] })
    expect(res.json.data).toMatchObject({ queued: 0, skipped: [{ fixId: FIX, reason: 'Only the owner merges in this app. Open the fix and merge it there, signed in as an owner.' }] })
    expect(db.table('fix_merge_queue')).toHaveLength(0)
  })
  it('stops a row queued before it was turned on; a rule it cannot read moves nothing', async () => {
    const { runMergeQueue } = await import('../../supabase/functions/merge-queue/worker.ts')
    const merge = vi.fn()
    seed(true)
    expect(await runMergeQueue(db as never, { merge } as never)).toEqual({ owner_merges: 1 })
    expect(db.table('fix_merge_queue')[0]).toMatchObject({ state: 'blocked', detail: expect.stringContaining('Only the owner merges') })
    seed(false)
    const inner = db
    db = { ...inner, from: (t: string) => (t === 'project_settings' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: 'XX000', message: 'down' } }) }) }) } : inner.from(t)) } as never
    expect(await runMergeQueue(db as never, { merge } as never)).toEqual({ owner_merges: 1 })
    expect(inner.table('fix_merge_queue')[0]).toMatchObject({ state: 'queued', detail: null })
    expect(merge).not.toHaveBeenCalled()
  })
})
