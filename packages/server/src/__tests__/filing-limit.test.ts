/**
 * An audit files no more than its app can fix (ADR 0145): the day's places come from what the app
 * verifiably closed, a checked security hole or data loss is never held, and a detector whose findings
 * are often left alone is believed less.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { allowedPerDay, countsToLimit, detectorRecords, filedEvidence, type DetectorRow } from '../../supabase/functions/_shared/filing-limit.ts'

let foundNotFiled: typeof import('../../supabase/functions/_shared/found-not-filed.ts')['foundNotFiled']
let limit: typeof import('../../supabase/functions/_shared/filing-limit-db.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
  limit = await import('../../supabase/functions/_shared/filing-limit-db.ts')
  ;({ foundNotFiled } = await import('../../supabase/functions/_shared/found-not-filed.ts'))
})

const NOW = new Date('2026-12-17T00:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()
const P = '10000000-0000-4000-8000-000000000001'
const P2 = '10000000-0000-4000-8000-000000000002'

describe('the day', () => {
  it('is what the app closed a day over the last week, and at least one', () => {
    expect([0, 6, 7, 13, 14, 70].map(allowedPerDay)).toEqual([1, 1, 1, 1, 2, 10])
  })

  it('holds an unchecked finding, never a checked risk or what someone ran into', () => {
    const f = { byAudit: true, knownBy: 'inferred', riskKind: null, evidenceLevel: 'suspected' }
    expect(countsToLimit(f)).toBe(true)
    expect(countsToLimit({ ...f, evidenceLevel: 'verified' })).toBe(true)
    expect(countsToLimit({ ...f, riskKind: 'security' })).toBe(true)
    expect(countsToLimit({ ...f, riskKind: 'security', evidenceLevel: 'verified' })).toBe(false)
    expect(countsToLimit({ ...f, riskKind: 'data_loss', evidenceLevel: 'reproduced' })).toBe(false)
    expect(countsToLimit({ ...f, knownBy: 'lived' })).toBe(false)
    expect(countsToLimit({ ...f, byAudit: false })).toBe(false)
  })
})

describe('claimFiling', () => {
  const db = (over: Record<string, unknown[]> = {}, rpcError: string | null = null, failRead?: string) => makeFakeDb(
    { fix_attempts: [], reports: [], ...over } as never,
    { rpcError: () => (rpcError ? { code: 'P0001', message: rpcError } : null), failRead: (t: string) => (t === failRead ? 'timeout' : null) },
  )

  it('asks for the places the last week earned, counting each bug once and none that came back', async () => {
    const ship = (report_id: string, over = {}) => ({ project_id: P, report_id, shipped_at: daysAgo(1), regressed_at: null, ...over })
    const d = db({
      fix_attempts: [...Array.from({ length: 13 }, (_, i) => ship(`r${i}`)), ship('r0'), ship('back', { regressed_at: daysAgo(0) }), ship('old', { shipped_at: daysAgo(9) })],
      reports: [{ id: 'v1', project_id: P, status: 'verified', closed_at: daysAgo(2), verified_at: null }, { id: 'r1', project_id: P, status: 'verified', closed_at: daysAgo(2), verified_at: null }],
    })
    expect(await limit.claimFiling(d as never, P, NOW)).toEqual({ ok: true })
    expect(d.rpcCalls).toEqual([{ fn: 'scoped_rate_limit_claim', args: { p_user_id: P, p_scope: 'audit_report_file', p_max_per_window: 2, p_window: '24 hours' } }])
  })

  it('says what is allowed when the day is full, and refuses when it cannot tell', async () => {
    expect(await limit.claimFiling(db({}, 'rate_limit_exceeded: scope=audit_report_file') as never, P, NOW)).toEqual({ ok: false, code: 'FILING_LIMIT', allowedToday: 1, closedPerDay: 0 })
    expect(await limit.claimFiling(db({}, 'connection reset') as never, P, NOW)).toEqual({ ok: false, code: 'UNAVAILABLE' })
    expect(await limit.claimFiling(db({}, null, 'fix_attempts') as never, P, NOW)).toEqual({ ok: false, code: 'UNAVAILABLE' })
  })
})

describe("a detector's record", () => {
  const rows = (detector: string, n: number, status: string, closed_reason: string | null = null, age = 5): DetectorRow[] => Array.from({ length: n }, () => ({ detector, status, closed_reason, created_at: daysAgo(age) }))

  it('counts what nobody acted on, and leaves out what says nothing about the finding', () => {
    const [d] = detectorRecords([
      ...rows('audit:a', 8, 'fixed'),
      ...rows('audit:a', 1, 'dismissed', 'false_alarm'),
      ...rows('audit:a', 1, 'classified', null, 40),
      ...rows('audit:a', 3, 'dismissed', 'duplicate'),
      ...rows('audit:a', 1, 'dismissed', 'accepted_risk'),
      ...rows('audit:a', 4, 'classified'),
      ...rows('audit:a', 1, 'fixing', null, 40),
    ], NOW)
    expect(d).toEqual({ detector: 'audit:a', filed: 19, notActedOn: 2, rate: 2 / 11, few: false, suspectedOnly: true })
  })

  it('says nothing under ten settled, allows exactly 10%, and only an audit is held to it', () => {
    const of = (list: DetectorRow[]) => detectorRecords(list, NOW)[0]!
    expect(of([...rows('audit:b', 1, 'fixed'), ...rows('audit:b', 8, 'dismissed')])).toMatchObject({ rate: null, few: true, suspectedOnly: false })
    expect(of([...rows('audit:c', 9, 'verified'), ...rows('audit:c', 1, 'dismissed', 'wont_fix')])).toMatchObject({ rate: 0.1, suspectedOnly: false })
    expect(of([...rows('sentry', 5, 'fixed'), ...rows('sentry', 5, 'dismissed')])).toMatchObject({ rate: 0.5, suspectedOnly: false })
  })

  it('an unreliable audit files as suspected, unless someone made it happen or a fixed rule read it', () => {
    expect(filedEvidence(['second_model'], true)).toEqual({ evidence_checks: [], evidence_level: 'suspected' })
    expect(filedEvidence(['second_model', 'reproduced'], true)).toEqual({ evidence_checks: ['reproduced'], evidence_level: 'reproduced' })
    expect(filedEvidence(['second_model'], false)).toEqual({ evidence_checks: ['second_model'], evidence_level: 'verified' })
    expect(filedEvidence(['fixed_rule'], true)).toEqual({ evidence_checks: ['fixed_rule'], evidence_level: 'verified' })
    expect(filedEvidence(undefined, true)).toBeNull()
  })

  it('reads every app of the owner and no one else, and an unreadable record is not an empty one', async () => {
    const report = (id: string, project_id: string) => ({ id, project_id, detector: 'audit:a', status: 'fixed', closed_reason: null, created_at: daysAgo(1) })
    const d = makeFakeDb({ projects: [{ id: P, owner_id: 'o' }, { id: P2, owner_id: 'o' }, { id: 'other', owner_id: 'x' }], reports: [report('1', P), report('2', P2), report('3', 'other')] })
    expect(await limit.detectorsFor(d as never, P, { now: NOW })).toMatchObject([{ detector: 'audit:a', filed: 2 }])
    expect(await limit.detectorsFor(makeFakeDb({ projects: [{ id: P, owner_id: 'o' }], reports: [] }, { failRead: (t) => (t === 'reports' ? 'timeout' : null) }) as never, P)).toBeNull()
  })
})

describe('found, not filed', () => {
  it("is the run's findings without a report; null for an answer that lists none", async () => {
    const answer = '```json\n{"findings":[{"title":"a"},{"title":"b"},{"title":"c"}]}\n```'
    const d = makeFakeDb({ reports: [{ id: '1', project_id: P, custom_metadata: { evidence: { run_id: 'run' } } }] })
    expect(await foundNotFiled(d as never, { id: 'run', project_id: P }, [answer])).toBe(2)
    expect(await foundNotFiled(d as never, { id: 'run', project_id: P }, ['I could not read it.'])).toBeNull()
  })
})
