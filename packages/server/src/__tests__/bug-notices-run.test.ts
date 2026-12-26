/**
 * FILE: packages/server/src/__tests__/bug-notices-run.test.ts
 * PURPOSE: One round of notices: only people who may decide in the app, nothing about a report that was
 *          put off, never twice when two rounds run at once, once more when no device was reached, nobody
 *          forgotten however many there are, and no memory from a read that failed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }
const queues = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]>, broken: null as string | null, asked: [] as string[][] }))
vi.mock('../../supabase/functions/_shared/fix-queue-load.ts', () => ({
  // As the real one: it reads, and takes a failed read as an empty list.
  loadFixQueues: async (db: { from: (t: string) => { select: (c: string) => { in: (c: string, v: string[]) => Promise<unknown> } } }, ids: string[]) => {
    queues.asked.push(ids)
    await db.from(queues.broken && ids.includes(queues.broken) ? 'broken' : 'fix_attempts').select('id').in('project_id', ids)
    return new Map(
      ids.map((id) => {
        const needs_you = queues.broken && ids.includes(queues.broken) ? [] : (queues.rows[id] ?? [])
        return [id, { needs_you, counts: { needs_you: needs_you.length } }]
      }),
    )
  },
}))
const { runBugNotices } = await import('../../supabase/functions/_shared/bug-notices-run.ts')
const { accessibleProjectIds, writableApps } = await import('../../supabase/functions/_shared/project-access.ts')

const NOON = new Date('2026-12-24T12:00:00Z')
const ready = (id: string, title_by_ai = false) => ({
  report_id: id,
  title: `Bug ${id}`,
  title_by_ai,
  bug_state: { state: 'ready_to_review', label: '', line: '', action: { kind: 'none', label: '' }, fix_offered: false },
  attempt: { id: `a-${id}` },
  at: null,
})
const settings = (user_id: string, over: Row = {}): Row => ({
  user_id, serious: true, ready: true, stuck: true, critical_at_night: false, time_zone: 'UTC', quiet_from: 22, quiet_to: 8, last_sent_at: null, told: {}, round_at: '2026-12-24T00:00:00.000Z', ...over,
})
const tables = (over: Record<string, Row[]> = {}) => ({
  user_push_subscriptions: [{ user_id: 'owner' }, { user_id: 'owner' }, { user_id: 'viewer' }],
  user_notice_settings: [settings('owner'), settings('viewer')],
  organization_members: [
    { user_id: 'owner', organization_id: 'o', role: 'owner' },
    { user_id: 'viewer', organization_id: 'o', role: 'viewer' },
  ],
  project_members: [],
  projects: [{ id: 'p', name: 'Shop', organization_id: 'o', owner_id: 'owner' }],
  reports: [{ id: '1', custom_metadata: null }, { id: '2', custom_metadata: { security_check: { later: { until: '2027-01-10' } } } }],
  ...over,
})
type Sent = { userId: string; payload: Record<string, unknown>; urgency?: string }
let sent: Sent[]
let answer: { sent: number; failed: number }
const deps = {
  configured: () => true,
  appsOf: async (db: never, userId: string) => writableApps(db, userId, await accessibleProjectIds(db, userId, { strict: true })),
  send: async (_db: never, userId: string, payload: Record<string, unknown>, opts?: { urgency?: string }) => {
    sent.push({ userId, payload, urgency: opts?.urgency })
    return answer
  },
} as never
const makeDb = (t = tables(), maxRows?: number) =>
  makeFakeDb(t, { uniques: { user_notice_settings: ['user_id'] }, maxRows, failRead: (table) => (table === 'broken' ? 'upstream timeout' : null) })

beforeEach(() => {
  sent = []
  answer = { sent: 1, failed: 0 }
  queues.rows = { p: [ready('1', true)] }
  queues.broken = null
  queues.asked = []
})

describe('runBugNotices', () => {
  it('tells the person who may decide, once; a viewer gets nothing', async () => {
    const db = makeDb()
    await runBugNotices(db as never, NOON, deps)
    expect(sent.map((s) => s.userId)).toEqual(['owner'])
    expect(sent[0]!.payload).toMatchObject({ title: 'A fix is ready in Shop', url: '/reports/1?project=p', tag: 'bug-1', aiGenerated: true })
    expect(String(sent[0]!.payload.body)).toContain("AI-generated: Mushi Mushi's AI wrote the report title.")
    await runBugNotices(db as never, new Date(NOON.getTime() + 3 * 3_600_000), deps)
    expect(sent).toHaveLength(1)
  })

  it('carries the number for the icon: everything that needs this person now, told before or not', async () => {
    queues.rows = { p: [ready('1'), ready('4')], q: [ready('5')] }
    const db = makeDb(tables({
      projects: [{ id: 'p', name: 'Shop', organization_id: 'o', owner_id: 'owner' }, { id: 'q', name: 'Blog', organization_id: 'o', owner_id: 'owner' }],
      user_notice_settings: [settings('owner', { told: { 'ready:a-4': '2026-12-24', 'ready:a-5': '2026-12-24' } })],
    }))
    await runBugNotices(db as never, NOON, deps)
    expect(sent.map((s) => [s.payload.tag, s.payload.waiting])).toEqual([['bug-1', 3]])
  })

  it('a report put off to a later day is not announced, and is news when its day comes', async () => {
    queues.rows = { p: [ready('2')] }
    const db = makeDb()
    await runBugNotices(db as never, NOON, deps)
    expect(sent).toEqual([])
    await runBugNotices(db as never, new Date('2027-01-10T12:00:00Z'), deps)
    expect(sent.map((s) => s.payload.tag)).toEqual(['bug-2'])
  })

  it('a person without settings is not looked at; the first round after them only learns what is there', async () => {
    const db = makeDb(tables({ user_notice_settings: [], user_push_subscriptions: [{ user_id: 'owner' }] }))
    expect(await runBugNotices(db as never, NOON, deps)).toEqual({ people: 0, notices: 0, waiting: 0 })
    db.tables.user_notice_settings.push(settings('owner', { told: null }))
    await runBugNotices(db as never, NOON, deps)
    expect(sent).toEqual([])
    queues.rows = { p: [ready('1'), ready('3')] }
    db.tables.reports.push({ id: '3', custom_metadata: null })
    await runBugNotices(db as never, new Date(NOON.getTime() + 300_000), deps)
    expect(sent.map((s) => s.payload.tag)).toEqual(['bug-3'])
  })

  it('a notice that reached no device is not marked as told and is tried again after the wait', async () => {
    const db = makeDb()
    answer = { sent: 0, failed: 1 }
    expect(await runBugNotices(db as never, NOON, deps)).toEqual({ people: 2, notices: 0, waiting: 0 })
    expect(db.tables.user_notice_settings[0]!.told).toEqual({})
    answer = { sent: 1, failed: 0 }
    await runBugNotices(db as never, new Date(NOON.getTime() + 300_000), deps)
    expect(sent).toHaveLength(1)
    await runBugNotices(db as never, new Date(NOON.getTime() + 2 * 3_600_000), deps)
    expect(sent).toHaveLength(2)
    expect(db.tables.user_notice_settings[0]!.told).toEqual({ 'ready:a-1': '2026-12-24' })
  })

  it('leaves the memory alone when nothing changed, in whatever order the database gives the memory back', async () => {
    queues.rows = { p: [ready('1'), ready('2')] }
    const told = { 'ready:a-2': '2026-12-24', 'ready:a-1': '2026-12-24' }
    const db = makeDb(tables({ user_notice_settings: [settings('owner', { told })] }))
    await runBugNotices(db as never, NOON, deps)
    expect(db.tables.user_notice_settings[0]!.told).toBe(told)
  })

  it('two rounds at once send one notice: whoever saves the memory first sends', async () => {
    const db = makeDb()
    await Promise.all([runBugNotices(db as never, NOON, deps), runBugNotices(db as never, new Date(NOON.getTime() + 1), deps)])
    expect(sent).toHaveLength(1)
  })

  it('also when both start in the same millisecond', async () => {
    const db = makeDb()
    await Promise.all([runBugNotices(db as never, NOON, deps), runBugNotices(db as never, NOON, deps)])
    expect(sent).toHaveLength(1)
  })

  it.each([['before it saved the memory', 'appsOf'], ['while its notice was on the way', 'send']] as const)('a slow round, still busy %s when the next one runs, tells nobody a second time', async (_when, step) => {
    const db = makeDb()
    const live = deps as unknown as Record<'appsOf' | 'send', (...args: unknown[]) => Promise<unknown>>
    let reached = () => {}
    let goOn = () => {}
    const there = new Promise<void>((resolve) => { reached = resolve })
    const held = new Promise<void>((resolve) => { goOn = resolve })
    const slow = { ...live, [step]: async (...args: unknown[]) => { reached(); await held; return live[step](...args) } } as never
    const first = runBugNotices(db as never, NOON, slow)
    await there
    const next = await runBugNotices(db as never, new Date(NOON.getTime() + 300_000), deps)
    goOn()
    await first
    expect(next.notices).toBe(step === 'appsOf' ? 1 : 0)
    expect(sent).toHaveLength(1)
  })

  const many = (n: number) => {
    const people = Array.from({ length: n }, (_, i) => `u${String(i).padStart(3, '0')}`)
    return tables({
      user_push_subscriptions: people.map((user_id) => ({ id: `d-${user_id}`, user_id })),
      user_notice_settings: people.map((user_id) => settings(user_id)),
      organization_members: people.map((user_id) => ({ user_id, organization_id: 'o', role: 'member' })),
    })
  }

  it('more people than the server hands out at once: every one of them is told, some in the next rounds', async () => {
    const db = makeDb(many(250), 40)
    const first = await runBugNotices(db as never, NOON, deps)
    expect(first).toEqual({ people: 100, notices: 100, waiting: 150 })
    await runBugNotices(db as never, new Date(NOON.getTime() + 300_000), deps)
    await runBugNotices(db as never, new Date(NOON.getTime() + 600_000), deps)
    expect(new Set(sent.map((s) => s.userId)).size).toBe(250)
    expect(sent).toHaveLength(250)
  })

  it('a round that is cut off starts with the others next time', async () => {
    const db = makeDb(many(30))
    const cut = { ...(deps as object), send: async () => new Promise(() => {}) } as never
    void runBugNotices(db as never, NOON, cut)
    await vi.waitFor(() => expect(db.tables.user_notice_settings.filter((r) => r.last_sent_at !== null)).toHaveLength(1))
    await runBugNotices(db as never, new Date(NOON.getTime() + 300_000), deps)
    expect(sent.slice(0, 20).map((s) => s.userId)).toEqual(Array.from({ length: 20 }, (_, i) => `u0${i + 10}`))
  })

  it('a failed read keeps back only the people with one of those apps, and makes no memory', async () => {
    const others = Array.from({ length: 20 }, (_, i) => `q${String(i).padStart(2, '0')}`)
    const db = makeDb(
      tables({
        user_push_subscriptions: [{ user_id: 'broken' }, { user_id: 'fine' }],
        user_notice_settings: [settings('broken', { told: null }), settings('fine')],
        organization_members: [],
        projects: [...others.map((id) => ({ id, name: id, organization_id: null, owner_id: 'broken' })), { id: 'p', name: 'Shop', organization_id: null, owner_id: 'fine' }],
      }),
    )
    queues.broken = 'q03'
    expect(await runBugNotices(db as never, NOON, deps)).toEqual({ people: 1, notices: 1, waiting: 0 })
    expect(sent.map((s) => s.userId)).toEqual(['fine'])
    expect(db.tables.user_notice_settings[0]!.told).toBeNull()
    queues.broken = null
    queues.rows = { ...queues.rows, q03: [ready('9')] }
    await runBugNotices(db as never, new Date(NOON.getTime() + 300_000), deps)
    expect(db.tables.user_notice_settings[0]!.told).toEqual({ 'ready:a-9': '2026-12-24' })
    expect(sent).toHaveLength(1)
  })

  it('apps whose rows fill a read are read again in halves', async () => {
    const db = makeDb(
      tables({
        projects: ['p', 'q'].map((id) => ({ id, name: id, organization_id: 'o', owner_id: 'owner' })),
        fix_attempts: Array.from({ length: 1000 }, (_, i) => ({ id: `f${i}`, project_id: i % 2 ? 'p' : 'q' })),
      }),
    )
    await runBugNotices(db as never, NOON, deps)
    expect(queues.asked).toEqual([['p', 'q'], ['p'], ['q']])
    expect(sent).toHaveLength(1)
  })

  it('a server without keys does nothing', async () => {
    const db = makeDb()
    expect(await runBugNotices(db as never, NOON, { ...(deps as object), configured: () => false } as never)).toEqual({ people: 0, notices: 0, waiting: 0 })
    expect(sent).toEqual([])
  })
})
