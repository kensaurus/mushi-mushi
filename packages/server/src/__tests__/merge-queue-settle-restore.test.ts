/**
 * FILE: packages/server/src/__tests__/merge-queue-settle-restore.test.ts
 * PURPOSE: The merge queue never shows a PR that is already closed or merged
 *          (2026-12-04: three rows of PRs closed in October and November stayed
 *          "queued" and the panel said the next train leaves within minutes),
 *          and Remove has an audited Undo.
 *
 *          - settleClosedQueueRows: closed -> removed, merged -> merged; open,
 *            train members and leased rows stay.
 *          - GET /v1/admin/merge-queue settles on read.
 *          - POST /v1/admin/merge-queue/:id/restore puts a row a person took out
 *            back, audited, within 15 minutes and only while its PR is open.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-0000000000cc'
const USER = '2000000f-0000-4000-8000-0000000000cc'
const ROW = '4000000f-0000-4000-8000-0000000000cc'
const FA = '5000000f-0000-4000-8000-0000000000cc'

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
let settle: typeof import('../../supabase/functions/_shared/merge-queue-settle.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerMergeQueueRoutes } = await import('../../supabase/functions/api/routes/merge-queue.ts')
  settle = await import('../../supabase/functions/_shared/merge-queue-settle.ts')
  app = new Hono()
  registerMergeQueueRoutes(app as never)
})

beforeEach(() => {
  mocks.audit.mockReset().mockResolvedValue(undefined)
  mocks.role.value = 'owner'
})

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

function queueRow(over: Record<string, unknown> = {}) {
  return {
    id: ROW,
    fix_attempt_id: FA,
    project_id: P,
    repo: 'acme/app',
    pr_number: 854,
    state: 'queued',
    detail: null,
    head_sha: null,
    queued_at: minutesAgo(60 * 24 * 30),
    updated_at: minutesAgo(60 * 24 * 30),
    merged_at: null,
    conflict_agents: 0,
    train_id: null,
    claimed_until: null,
    ...over,
  }
}

describe('settleClosedQueueRows', () => {
  it('takes closed PRs out and marks merged ones merged; open, train and leased rows stay', async () => {
    const rows = [
      queueRow({ id: 'r-closed', fix_attempt_id: 'fa-closed' }),
      queueRow({ id: 'r-merged', fix_attempt_id: 'fa-merged', state: 'blocked' }),
      queueRow({ id: 'r-open', fix_attempt_id: 'fa-open' }),
      queueRow({ id: 'r-draft', fix_attempt_id: 'fa-draft' }),
      queueRow({ id: 'r-train', fix_attempt_id: 'fa-closed-2', state: 'waiting', train_id: 't1' }),
      queueRow({ id: 'r-leased', fix_attempt_id: 'fa-closed-3', claimed_until: new Date(Date.now() + 60_000).toISOString() }),
      queueRow({ id: 'r-gone', fix_attempt_id: 'fa-closed-4', state: 'removed' }),
    ]
    db = makeFakeDb({
      fix_merge_queue: rows,
      fix_attempts: [
        { id: 'fa-closed', pr_state: 'closed', merged_at: null },
        { id: 'fa-merged', pr_state: 'merged', merged_at: '2026-10-30T17:22:46Z' },
        { id: 'fa-open', pr_state: 'open', merged_at: null },
        { id: 'fa-draft', pr_state: 'draft', merged_at: null },
        { id: 'fa-closed-2', pr_state: 'closed', merged_at: null },
        { id: 'fa-closed-3', pr_state: 'closed', merged_at: null },
        { id: 'fa-closed-4', pr_state: 'closed', merged_at: null },
      ],
    })
    const out = await settle.settleClosedQueueRows(db as never, rows)
    expect([...out.keys()].sort()).toEqual(['r-closed', 'r-merged'])
    const byId = (id: string) => db.table('fix_merge_queue').find((r) => r.id === id)!
    expect(byId('r-closed')).toMatchObject({ state: 'removed', detail: settle.CLOSED_DETAIL })
    expect(byId('r-merged')).toMatchObject({ state: 'merged', detail: settle.MERGED_ELSEWHERE_DETAIL, merged_at: '2026-10-30T17:22:46Z' })
    for (const id of ['r-open', 'r-draft']) expect(byId(id).state).toBe('queued')
    expect(byId('r-train').state).toBe('waiting')
    expect(byId('r-leased').state).toBe('queued')
  })
})

describe('GET /v1/admin/merge-queue', () => {
  it('a row whose PR closed weeks ago comes back removed, and the table says so too', async () => {
    db = makeFakeDb({
      fix_merge_queue: [queueRow()],
      fix_attempts: [{ id: FA, pr_state: 'closed', merged_at: null }],
      release_trains: [],
      project_settings: [{ project_id: P, release_mode: 'train', train_interval_minutes: 360, train_max_members: 15, auto_decide_enabled: false }],
      fix_merge_gates: [],
    })
    const res = await app.request(`/v1/admin/merge-queue?projectId=${P}`)
    expect(res.status).toBe(200)
    const json = (await res.json()) as { data: { rows: Array<Record<string, unknown>> } }
    expect(json.data.rows).toHaveLength(1)
    expect(json.data.rows[0]).toMatchObject({ id: ROW, state: 'removed', detail: 'The pull request was closed without merging.' })
    expect(db.table('fix_merge_queue')[0]).toMatchObject({ state: 'removed' })
  })
})

describe('POST /v1/admin/merge-queue/:id/restore (Undo)', () => {
  const restore = async () => {
    const res = await app.request(`/v1/admin/merge-queue/${ROW}/restore`, { method: 'POST' })
    return { status: res.status, json: (await res.json()) as Record<string, any> }
  }
  const removedRow = (minutes: number) => queueRow({ state: 'removed', detail: 'Taken out of the queue.', updated_at: minutesAgo(minutes) })

  it('puts a row a person removed back in the queue, and audits it', async () => {
    db = makeFakeDb({ fix_merge_queue: [removedRow(2)], fix_attempts: [{ id: FA, pr_state: 'open', merged_at: null }] })
    const res = await restore()
    expect(res.status).toBe(200)
    expect(db.table('fix_merge_queue')[0]).toMatchObject({ state: 'queued', detail: 'Put back in the queue.' })
    expect(mocks.audit).toHaveBeenCalledWith(db, P, USER, 'settings.updated', 'fix_merge_queue', ROW, {
      restored: true,
      repo: 'acme/app',
      pr_number: 854,
      fix_attempt_id: FA,
    })
  })

  it('refuses after 15 minutes, for a PR closed since, and for a row the queue itself removed', async () => {
    db = makeFakeDb({ fix_merge_queue: [removedRow(16)], fix_attempts: [{ id: FA, pr_state: 'open', merged_at: null }] })
    expect(await restore()).toMatchObject({ status: 409, json: { error: { code: 'RESTORE_EXPIRED' } } })
    db = makeFakeDb({ fix_merge_queue: [removedRow(2)], fix_attempts: [{ id: FA, pr_state: 'closed', merged_at: null }] })
    expect(await restore()).toMatchObject({ status: 409, json: { error: { code: 'PR_CLOSED' } } })
    db = makeFakeDb({
      fix_merge_queue: [queueRow({ state: 'removed', detail: 'The pull request was closed without merging.', updated_at: minutesAgo(1) })],
      fix_attempts: [{ id: FA, pr_state: 'open', merged_at: null }],
    })
    expect(await restore()).toMatchObject({ status: 409, json: { error: { code: 'NOT_RESTORABLE' } } })
    expect(db.table('fix_merge_queue')[0].state).toBe('removed')
    expect(mocks.audit).not.toHaveBeenCalled()
  })

  it('a viewer cannot put a PR back', async () => {
    mocks.role.value = 'viewer'
    db = makeFakeDb({ fix_merge_queue: [removedRow(2)], fix_attempts: [{ id: FA, pr_state: 'open', merged_at: null }] })
    expect((await restore()).status).toBe(403)
    expect(db.table('fix_merge_queue')[0].state).toBe('removed')
  })
})
