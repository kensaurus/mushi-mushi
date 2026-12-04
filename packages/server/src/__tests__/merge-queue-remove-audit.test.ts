/**
 * FILE: packages/server/src/__tests__/merge-queue-remove-audit.test.ts
 * PURPOSE: DELETE /v1/admin/merge-queue/:id takes a PR out of the queue and
 *          writes an audit row naming the repo, PR and the state it left
 *          (2026-12-04: removing four rows from the console left no trace in
 *          the audit log). A viewer cannot remove, and a merged row stays.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-0000000000bb'
const USER = '2000000f-0000-4000-8000-0000000000bb'
const ROW = '4000000f-0000-4000-8000-0000000000bb'

const mocks = vi.hoisted(() => ({ audit: vi.fn(), role: { value: 'owner' as string | null } }))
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
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: (...a: unknown[]) => mocks.audit(...a) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: vi.fn(), keepAlive: <T,>(p: T) => p }))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, userCanAccessProject: async () => ({ allowed: true, role: mocks.role.value }) }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerMergeQueueRoutes } = await import('../../supabase/functions/api/routes/merge-queue.ts')
  app = new Hono()
  registerMergeQueueRoutes(app as never)
})

beforeEach(() => {
  mocks.audit.mockReset().mockResolvedValue(undefined)
  mocks.role.value = 'owner'
})

const row = (state: string) => ({ id: ROW, project_id: P, state, repo: 'acme/app', pr_number: 982, fix_attempt_id: 'fa-1' })

async function remove() {
  const res = await app.request(`/v1/admin/merge-queue/${ROW}`, { method: 'DELETE' })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

describe('DELETE /v1/admin/merge-queue/:id', () => {
  it('takes the PR out of the queue and audits who, which PR and from what state', async () => {
    db = makeFakeDb({ fix_merge_queue: [row('blocked')] })
    const res = await remove()
    expect(res.status).toBe(200)
    expect(db.table('fix_merge_queue')[0]).toMatchObject({ state: 'removed' })
    expect(mocks.audit).toHaveBeenCalledWith(db, P, USER, 'settings.updated', 'fix_merge_queue', ROW, {
      removed: true,
      repo: 'acme/app',
      pr_number: 982,
      fix_attempt_id: 'fa-1',
      from_state: 'blocked',
    })
  })

  it('a viewer cannot remove, and a merged row stays; neither is audited', async () => {
    mocks.role.value = 'viewer'
    db = makeFakeDb({ fix_merge_queue: [row('queued')] })
    expect((await remove()).status).toBe(403)
    mocks.role.value = 'owner'
    db = makeFakeDb({ fix_merge_queue: [row('merged')] })
    expect((await remove()).status).toBe(409)
    expect(mocks.audit).not.toHaveBeenCalled()
  })
})
