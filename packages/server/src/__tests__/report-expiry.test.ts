/**
 * FILE: packages/server/src/__tests__/report-expiry.test.ts
 * PURPOSE: The writes behind "Expire them", its Undo and the automatic expiry
 *          (_shared/report-expiry.ts): a status change with the old status
 *          kept, never a delete; compare-and-set on the status read; a report
 *          in a worker's queue is never set aside; Undo only touches a report
 *          an expiry set aside; the automatic run takes only apps with "Decide
 *          for me" on and at most AUTO_EXPIRE_PER_RUN reports.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const notify = vi.hoisted(() => ({ fn: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: notify.fn }))

import { AUTO_EXPIRE_PER_RUN, expireReports, runAutoExpire, unexpireReports } from '../../supabase/functions/_shared/report-expiry.ts'
import { createFakeDb, eqValue, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

beforeEach(() => notify.fn.mockClear())

const NOW = new Date('2026-12-01T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()

const report = (id: string, status = 'triaged', over: Record<string, unknown> = {}) => ({ id, project_id: 'p1', status, created_at: daysAgo(60), closed_reason: null, custom_metadata: { source: 'sdk' }, ...over })
const closedPr = (reportId: string, n: number, days = 40) =>
  Array.from({ length: n }, (_, i) => ({ id: `${reportId}-a${i}`, report_id: reportId, status: 'completed', pr_url: `https://github.com/o/r/pull/${i}`, pr_state: 'closed', merged_at: null, failure_category: null, error: null, created_at: daysAgo(days + i), completed_at: daysAgo(days + i) }))

function fake(opts: { reports: Array<ReturnType<typeof report>>; attempts?: unknown[]; queued?: string[]; settingsOn?: string[]; updateHits?: (q: FakeQuery) => boolean }) {
  return createFakeDb((q) => {
    if (q.table === 'project_settings') return { data: (opts.settingsOn ?? ['p1']).map((project_id) => ({ project_id })) }
    if (q.table === 'reports' && q.op === 'select') return { data: opts.reports }
    if (q.table === 'reports' && q.op === 'update') return { data: opts.updateHits && !opts.updateHits(q) ? [] : [{ id: eqValue(q, 'id') }] }
    if (q.table === 'fix_attempts') return { data: opts.attempts ?? [] }
    if (q.table === 'work_queue') return { data: (opts.queued ?? []).map((report_id) => ({ report_id })) }
    return { data: null }
  })
}

describe('expireReports', () => {
  it('sets each report aside with its old status kept, compare-and-set on that status, and skips one in a worker queue', async () => {
    const { db, queries } = fake({ reports: [report('r1'), report('r2', 'classified'), report('r3')], attempts: closedPr('r1', 3), queued: ['r3'] })
    const out = await expireReports(db, ['r1', 'r2', 'r3'], { now: NOW, by: 'u1' })
    expect(Object.fromEntries(out.map((r) => [r.id, r.ok]))).toEqual({ r1: true, r2: true, r3: false })
    expect(out.find((r) => r.id === 'r3')!.message).toBe('It is in a worker lane, waiting to be fixed.')
    const ups = findQueries(queries, 'reports', 'update')
    expect(ups).toHaveLength(2)
    expect(ups[0]!.payload).toMatchObject({
      status: 'dismissed',
      closed_reason: 'expired_no_progress',
      custom_metadata: { source: 'sdk', expired: { at: NOW.toISOString(), from_status: 'triaged', cause: 'parked', by: 'u1' } },
    })
    expect(eqValue(ups[0]!, 'status')).toBe('triaged')
    expect(eqValue(ups[1]!, 'status')).toBe('classified')
    expect(findQueries(queries, 'reports', 'delete')).toEqual([])
  })

  it('says so when the report changed in between (the compare-and-set matched nothing)', async () => {
    const { db } = fake({ reports: [report('r1')], updateHits: () => false })
    const [r] = await expireReports(db, ['r1'], { now: NOW, by: 'u1' })
    expect(r).toEqual({ id: 'r1', ok: false, message: 'It changed while you looked; nothing was done.' })
  })
})

describe('unexpireReports', () => {
  it('restores the status the expiry kept, only on a report still set aside', async () => {
    const set = report('r1', 'dismissed', { closed_reason: 'expired_no_progress', custom_metadata: { expired: { at: daysAgo(1), from_status: 'reopened', cause: 'parked', by: 'auto' } } })
    const other = report('r2', 'dismissed', { closed_reason: 'wont_fix' })
    const { db, queries } = fake({ reports: [set, other] })
    const out = await unexpireReports(db, ['r1', 'r2'], { now: NOW })
    expect(out.map((r) => r.ok)).toEqual([true, false])
    const [up] = findQueries(queries, 'reports', 'update')
    expect(up!.payload).toMatchObject({ status: 'reopened', closed_reason: null })
    expect(eqValue(up!, 'closed_reason')).toBe('expired_no_progress')
  })
})

describe('runAutoExpire', () => {
  it('only in apps with "Decide for me" on, and only what Mushi gave up on 30+ days ago', async () => {
    const { db, queries } = fake({
      reports: [report('old'), report('fresh'), report('never')],
      attempts: [...closedPr('old', 3, 40), ...closedPr('fresh', 3, 5)],
    })
    const out = await runAutoExpire(db, { now: NOW })
    expect(out).toEqual({ expired: 1, looked: 3 })
    expect(findQueries(queries, 'reports', 'update').map((q) => eqValue(q, 'id'))).toEqual(['old'])
    // Bug reports only, waiting statuses only, created over 30 days ago.
    const [read] = findQueries(queries, 'reports', 'select')
    expect(eqValue(read!, 'lane')).toBe('bug')
  })

  // Lead 2026-12-09 (promise health N3): the automatic expiry closed end users' reports in silence
  // (glot.it 8 of 8). It now tells each end user's reporter, as a `dismissed` notice, and records it.
  it("tells an end user's reporter and records it; a machine's report stays silent", async () => {
    const { db, queries } = fake({
      reports: [
        report('user', 'triaged', { reporter_token_hash: 'rk1_abc', reporter_kind: 'end_user', source: 'widget' }),
        report('audit', 'triaged', { reporter_token_hash: 'code-audit', reporter_kind: 'machine', source: 'code_audit' }),
      ],
      attempts: [...closedPr('user', 3, 40), ...closedPr('audit', 3, 40)],
    })
    const out = await runAutoExpire(db, { now: NOW })
    expect(out.expired).toBe(2)
    const [read] = findQueries(queries, 'reports', 'select')
    expect(read!.columns).toContain('reporter_kind')
    const ups = findQueries(queries, 'reports', 'update')
    const byId = Object.fromEntries(ups.map((q) => [eqValue(q, 'id'), q.payload as { custom_metadata: Record<string, unknown> }]))
    expect(byId.user!.custom_metadata.close_notice).toMatchObject({ sent: true, wording: 'default', closed_reason: 'expired_no_progress', by: 'automatic' })
    expect(byId.audit!.custom_metadata).not.toHaveProperty('close_notice')
    expect(notify.fn).toHaveBeenCalledTimes(1)
    expect(notify.fn).toHaveBeenCalledWith(db, expect.objectContaining({
      reportId: 'user',
      reporterTokenHash: 'rk1_abc',
      newStatus: 'dismissed',
      closedReason: 'expired_no_progress',
      awardDismissPoints: false,
    }))
  })

  it("never sets an end user's idea aside, and reads what the reporter called it", async () => {
    const { db, queries } = fake({ reports: [report('idea', 'triaged', { user_category: 'feature' })], attempts: closedPr('idea', 3, 40) })
    expect(await runAutoExpire(db, { now: NOW })).toEqual({ expired: 0, looked: 1 })
    expect(findQueries(queries, 'reports', 'update')).toEqual([])
    await expireReports(db, ['idea'], { now: NOW, by: 'u1' })
    for (const read of findQueries(queries, 'reports', 'select')) expect(read.columns).toContain('user_category, user_intent')
  })

  it('does nothing when no app has it on, and never more than one run allows', async () => {
    expect(await runAutoExpire(fake({ reports: [report('x')], settingsOn: [] }).db, { now: NOW })).toEqual({ expired: 0, looked: 0 })
    const many = Array.from({ length: AUTO_EXPIRE_PER_RUN + 5 }, (_, i) => report(`r${i}`))
    const { db, queries } = fake({ reports: many, attempts: many.flatMap((r) => closedPr(r.id, 3, 40)) })
    const out = await runAutoExpire(db, { now: NOW })
    expect(out.expired).toBe(AUTO_EXPIRE_PER_RUN)
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(AUTO_EXPIRE_PER_RUN)
  })
})
