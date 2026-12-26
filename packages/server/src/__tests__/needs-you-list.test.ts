/**
 * GET /v1/admin/needs-you: what needs you in all your apps, as one list (the phone's "All apps").
 * The same apps and the same rule as the counts; capped; and it says so when a read failed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
const state = vi.hoisted(() => ({ ids: [] as string[], queues: new Map<string, unknown>(), db: null as unknown, load: null as null | ((db: unknown, ids: string[]) => Promise<void>), asked: [] as string[][], viewer: [] as string[] }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => { c.set('userId', 'u1'); await next() } }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  enumerateAccessibleProjectIds: async () => state.ids,
  dbError: (c: { json: (b: unknown, s: number) => Response }) => c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Safe words' } }, 500),
}))
vi.mock('../../supabase/functions/_shared/fix-queue-load.ts', () => ({
  loadFixQueues: async (db: unknown, ids: string[]) => {
    state.asked.push(ids)
    await state.load?.(db, ids)
    return state.queues
  },
}))

vi.mock('../../supabase/functions/_shared/project-access.ts', () => ({ writableApps: async (_db: unknown, _user: string, ids: string[]) => ids.filter((id) => !state.viewer.includes(id)) }))

import { Hono } from 'hono'
import { NEEDS_YOU_COUNTS_MAX_APPS, NEEDS_YOU_MAX_DONE, NEEDS_YOU_MAX_ROWS, registerNeedsYouCountsRoutes } from '../../supabase/functions/api/routes/needs-you-counts.ts'

const row = (id: string, st: string, extra: Row = {}) => ({
  report_id: id, title: `Bug ${id}`, title_by_ai: true, severity: 'high', at: '2026-12-24T10:00:00Z', from_person: true, group_id: 'g', cause_known: true,
  bug_state: { state: st, label: st, line: 'A line.', action: { kind: 'none', label: '' }, fix_offered: true },
  attempt: { id: 'f', rationale: 'long words', files_changed: ['a.ts'], error: 'raw output' },
  ...extra,
})
const queue = (needs_you: Row[], working: Row[] = [], done: Row[] = []) => ({ needs_you, working, done, counts: { needs_you: needs_you.length, working: working.length, done: done.length } })
const NAMES = { data: [{ id: 'a', name: 'Tally' }, { id: 'b', name: 'Night Bus' }], error: null }
const read = (answer: unknown, names: unknown = NAMES) => ({ from: (t: string) => ({ select: () => { const q = { in: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve(t === 'projects' ? names : answer).then(ok) }; return q } }) })
const get = async () => {
  const app = new Hono()
  registerNeedsYouCountsRoutes(app as never)
  const res = await app.request('/v1/admin/needs-you')
  return { status: res.status, body: (await res.json()) as { ok: boolean; data: { needs_you: Row[]; look_only: Row[]; working: Row[]; done: Row[]; counts: { needs_you: number; look_only: number; working: number; done: number }; incomplete: boolean } } }
}

beforeEach(() => {
  Object.assign(state, { ids: ['a', 'b'], queues: new Map(), db: read({ data: [], error: null }), load: null, asked: [], viewer: [] })
})

describe('GET /v1/admin/needs-you', () => {
  it('one list over the apps, in the order one app has, and each row names its app', async () => {
    state.queues = new Map([
      ['a', queue([row('a1', 'diagnosed', { severity: 'high', repeats: 3, combined: { count: 3, report_ids: ['a1'], line: '3 fixes in this PR' } }), row('a2', 'diagnosed', { severity: 'high', at: '2026-12-01T00:00:00Z' })], [row('a3', 'drafting', { at: '2026-12-24T01:00:00Z' })])],
      ['b', queue([row('b1', 'diagnosed', { severity: 'critical', at: '2026-12-02T00:00:00Z' })], [row('b2', 'drafting')])],
    ])
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.data.needs_you.map((r) => [r.project_id, r.report_id])).toEqual([['b', 'b1'], ['a', 'a1'], ['a', 'a2']])
    expect(body.data.working.map((r) => r.report_id)).toEqual(['b2', 'a3'])
    expect(body.data.counts).toEqual({ needs_you: 3, look_only: 0, working: 2, done: 0 })
    expect(body.data.needs_you.map((r) => r.project_name)).toEqual(['Night Bus', 'Tally', 'Tally'])
    expect(body.data.incomplete).toBe(false)
    expect(body.data.needs_you[1]).toMatchObject({ repeats: 3, combined: { line: '3 fixes in this PR' } })
    // Only what a list row shows: no diff, no raw run output.
    expect(Object.keys(body.data.needs_you[0]!).sort()).toEqual(['at', 'bug_state', 'project_id', 'project_name', 'report_id', 'severity', 'title', 'title_by_ai'])
    expect(JSON.stringify(body)).not.toContain('raw output')
  })

  it('where the person may only look, its bugs do not need them: the same as Home, the icon and the notices', async () => {
    state.viewer = ['b']
    state.queues = new Map([['a', queue([row('a1', 'diagnosed')])], ['b', queue([row('b1', 'diagnosed')], [row('b2', 'drafting')])]])
    const { body } = await get()
    expect([body.data.needs_you, body.data.look_only, body.data.working].map((p) => p.map((r) => r.report_id))).toEqual([['a1'], ['b1'], ['b2']])
    expect(body.data.counts).toEqual({ needs_you: 1, look_only: 1, working: 1, done: 0 })
  })

  it('reads only the apps the person may open, and only so many', async () => {
    state.ids = Array.from({ length: NEEDS_YOU_COUNTS_MAX_APPS + 3 }, (_, i) => `p${i}`)
    const { body } = await get()
    expect(state.asked).toEqual([state.ids.slice(0, NEEDS_YOU_COUNTS_MAX_APPS)])
    // Apps left out are bugs not read.
    expect(body.data.incomplete).toBe(true)
  })

  it('without an app it reads nothing and is an empty list', async () => {
    state.ids = []
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.data).toEqual({ needs_you: [], look_only: [], working: [], done: [], counts: { needs_you: 0, look_only: 0, working: 0, done: 0 }, incomplete: false })
    expect(state.asked).toEqual([])
  })

  it('the fixed ones come by the day their fix merged, not the day it was started', async () => {
    const fixed = (id: string, at: string, merged_at: string | null) => row(id, 'live', { at, attempt: { id: 'f', merged_at } })
    state.queues = new Map([
      ['a', queue([], [], [fixed('old', '2026-12-24T10:00:00Z', '2026-12-24T11:00:00Z')])],
      ['b', queue([], [], [fixed('slow', '2026-12-01T10:00:00Z', '2026-12-25T09:00:00Z'), ...Array.from({ length: NEEDS_YOU_MAX_DONE }, (_, i) => fixed(`x${i}`, '2026-12-02T10:00:00Z', null))])],
    ])
    const { body } = await get()
    expect(body.data.done.slice(0, 2).map((r) => [r.report_id, r.at])).toEqual([['slow', '2026-12-25T09:00:00Z'], ['old', '2026-12-24T11:00:00Z']])
    expect(body.data.done).toHaveLength(NEEDS_YOU_MAX_DONE)
    expect(body.data.counts.done).toBe(NEEDS_YOU_MAX_DONE + 2)
  })

  it('without the names it still answers, and says that something is missing', async () => {
    state.ids = ['a']
    state.queues = new Map([['a', queue([row('a1', 'diagnosed')])]])
    state.db = read({ data: [], error: null }, { data: null, error: { message: 'secret detail' } })
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.data.needs_you[0]).toMatchObject({ report_id: 'a1', project_name: null })
    expect(body.data.incomplete).toBe(true)
  })

  it('caps the rows and keeps the true number', async () => {
    state.ids = ['a']
    state.queues = new Map([['a', queue(Array.from({ length: NEEDS_YOU_MAX_ROWS + 5 }, (_, i) => row(`r${i}`, 'diagnosed')))]])
    const { body } = await get()
    expect(body.data.needs_you).toHaveLength(NEEDS_YOU_MAX_ROWS)
    expect(body.data.counts.needs_you).toBe(NEEDS_YOU_MAX_ROWS + 5)
    expect(body.data.incomplete).toBe(false)
  })

  it('says when a read inside failed or was cut, and never with the database words', async () => {
    state.load = async (db) => { await (db as { from: (t: string) => { select: () => PromiseLike<unknown> } }).from('reports').select() }
    state.db = read({ data: null, error: { message: 'relation "reports" secret detail' } })
    const failed = await get()
    expect(failed.status).toBe(200)
    expect(failed.body.data.incomplete).toBe(true)
    expect(JSON.stringify(failed.body)).not.toContain('secret detail')
    state.db = read({ data: Array.from({ length: 1000 }, () => ({})), error: null })
    expect((await get()).body.data.incomplete).toBe(true)
    state.db = read({ data: [{}], error: null })
    expect((await get()).body.data.incomplete).toBe(false)
  })

  it('answers with a safe sentence when the whole read breaks', async () => {
    state.load = async () => { throw new Error('connect ECONNREFUSED 10.0.0.1') }
    const { status, body } = await get()
    expect(status).toBe(500)
    expect(JSON.stringify(body)).not.toContain('10.0.0.1')
  })
})
