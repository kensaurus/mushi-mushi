/**
 * FILE: packages/server/src/__tests__/promise-health-judge-parity.test.ts
 * PURPOSE: One number for the grader's agreement (owner's review 2026-12-09, P0-A). The Judge
 *          page's header (GET /v1/admin/judge/stats: recentEvaluations, recentDisagreements) and
 *          promise health's N7 `diagnosis_agreement` read the same grades on one database and say
 *          the same thing: the header said 0 of 15 agreed while N7 said "Nothing measured yet".
 *          Home's Needs you row reads the same rule (judge-agreement.ts).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { buildNeedsYou } from '../../supabase/functions/_shared/project-home.ts'
import { diagnosisAgreement, judgeAgreementNeedsYou, latestGradePerReport } from '../../supabase/functions/_shared/judge-agreement.ts'

const P = '1000000f-0000-4000-8000-000000000000'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => Response }, e: { message: string }) => c.json({ ok: false, error: { message: e.message } }, 500),
  callerProjectIds: async () => [P],
  resolveOwnedProject: async () => ({ project: { id: P, name: 'App' } }),
}))

let judge: Hono
let health: typeof import('../../supabase/functions/_shared/promise-health.ts')
let healthDb: typeof import('../../supabase/functions/_shared/promise-health-db.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerJudgeRoutes } = await import('../../supabase/functions/api/routes/judge.ts')
  judge = new Hono()
  registerJudgeRoutes(judge as never)
  health = await import('../../supabase/functions/_shared/promise-health.ts')
  healthDb = await import('../../supabase/functions/_shared/promise-health-db.ts')
})

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
let n = 0
const grade = (agreed: boolean | null, extra: Row = {}): Row => ({ id: `e${++n}`, project_id: P, report_id: `r${n}`, judge_score: 0.4, classification_agreed: agreed, created_at: ago(2), ...extra })

async function judgeHeader(): Promise<{ graded: number; agreed: number }> {
  const res = await judge.request('/v1/admin/judge/stats')
  const d = ((await res.json()) as { data: { recentEvaluations: number; recentDisagreements: number } }).data
  return { graded: d.recentEvaluations, agreed: d.recentEvaluations - d.recentDisagreements }
}

async function n7(): Promise<{ value: number | null; of: number | null; state: string }> {
  const inputs = await healthDb.loadPromiseHealthInputs(db as never, P)
  const m = health.buildPromiseHealth(inputs).promises.find((p) => p.promise === 'N7')!.metrics.find((x) => x.id === 'diagnosis_agreement')!
  return { value: m.value, of: m.of, state: m.state }
}

describe("the grader's agreement: one number on the Judge page, in promise health and on Home", () => {
  it('15 of 15 disagreed: the header says 0 of 15, N7 says 0% of 15 Needs you, Home says it too', async () => {
    db = makeFakeDb({
      classification_evaluations: [
        ...Array.from({ length: 15 }, (_, i) => grade(false, { created_at: ago(1 + (i % 12)) })),
        grade(true, { created_at: ago(20) }), // outside the 14 days
        grade(true, { project_id: 'other' }), // another app
      ],
      reports: [],
      prompt_versions: [],
    }, { rpc: () => [] })
    const header = await judgeHeader()
    expect(header).toEqual({ graded: 15, agreed: 0 })
    expect(await n7()).toEqual({ value: 0, of: 15, state: 'needs_you' })

    const home = buildNeedsYou({ projectId: P, health: [], criticalWaiting: 0, pipeline: [], sdk: null, judgeAgreement: header })
    const row = home.find((i) => i.id === 'judge_agreement')!
    expect(row.text).toBe('The grader agreed with 0 of 15 diagnoses in the last 14 days. The target is 80%.')
    expect(row.action).toEqual({ label: 'Open Judge', to: `/judge?project=${P}` })
  })

  it('a grade with no verdict counts as agreed in both; at the 80% target nothing needs you', async () => {
    db = makeFakeDb({
      classification_evaluations: [...Array.from({ length: 7 }, () => grade(true)), grade(null), grade(false), grade(false)],
      reports: [],
      prompt_versions: [],
    }, { rpc: () => [] })
    const header = await judgeHeader()
    expect(header).toEqual({ graded: 10, agreed: 8 })
    expect(await n7()).toEqual({ value: 0.8, of: 10, state: 'ok' })
    expect(judgeAgreementNeedsYou(header)).toBe(false)
    expect(buildNeedsYou({ projectId: P, health: [], criticalWaiting: 0, pipeline: [], sdk: null, judgeAgreement: header }).some((i) => i.id === 'judge_agreement')).toBe(false)
  })

  it('a re-graded report counts once, by its latest grade, on the Judge page, in N7 and on Home', async () => {
    const grades = [
      // r-a: disagreed, then agreed on a re-grade. Counts once, as agreed.
      grade(false, { report_id: 'r-a', created_at: ago(6) }),
      grade(true, { report_id: 'r-a', created_at: ago(1) }),
      // r-b: agreed, then disagreed. Counts once, as disagreed.
      grade(true, { report_id: 'r-b', created_at: ago(5) }),
      grade(false, { report_id: 'r-b', created_at: ago(2) }),
      // r-c: graded three times, all disagreeing. Counts once.
      grade(false, { report_id: 'r-c', created_at: ago(9) }),
      grade(false, { report_id: 'r-c', created_at: ago(4) }),
      grade(false, { report_id: 'r-c', created_at: ago(3) }),
      // r-d: a grade older than the 14 days neither replaces nor adds to the recent one.
      grade(false, { report_id: 'r-d', created_at: ago(30) }),
      grade(true, { report_id: 'r-d', created_at: ago(2) }),
      ...Array.from({ length: 8 }, (_, i) => grade(true, { report_id: `r-x${i}` })),
    ]
    db = makeFakeDb({ classification_evaluations: grades, reports: [], prompt_versions: [] }, { rpc: () => [] })
    const header = await judgeHeader()
    // 12 reports: r-a, r-b, r-c, r-d and 8 more; r-b and r-c disagree.
    expect(header).toEqual({ graded: 12, agreed: 10 })
    expect(await n7()).toEqual({ value: 0.833, of: 12, state: 'ok' })
    // Home reads the 14 days' rows (project-home.ts) and counts them with the same rule.
    const homeRead = grades
      .filter((g) => Date.parse(String(g.created_at)) >= Date.now() - 14 * 86_400_000)
      .map((g) => ({ created_at: String(g.created_at), classification_agreed: g.classification_agreed as boolean | null, report_id: String(g.report_id) }))
    expect(diagnosisAgreement(homeRead)).toMatchObject(header)
  })

  it("latestGradePerReport keeps each report's newest row, in order, and every row with no report", () => {
    const rows = [
      { id: 1, report_id: 'a', created_at: ago(1) },
      { id: 2, report_id: 'a', created_at: ago(3) },
      { id: 3, report_id: null, created_at: ago(2) },
      { id: 4, report_id: 'b', created_at: ago(4) },
      { id: 5, report_id: null, created_at: ago(5) },
      { id: 6, report_id: 'b', created_at: ago(1) },
    ]
    expect(latestGradePerReport(rows).map((r) => r.id)).toEqual([1, 3, 5, 6])
  })

  it("N3's closes: end users' dismissed reports, told only by a sent close message", async () => {
    const report = (id: string, extra: Row): Row => ({ id, project_id: P, reporter_kind: 'end_user', status: 'dismissed', closed_reason: 'false_alarm', closed_at: ago(2), updated_at: ago(2), custom_metadata: {}, ...extra })
    const notice = (report_id: string, notification_type: string, status = 'sent'): Row => ({ id: `n-${report_id}-${notification_type}`, project_id: P, report_id, notification_type, status })
    db = makeFakeDb({
      reports: [
        report('told', { closed_reason: 'working_as_intended' }),
        report('held', {}), // its message is held: not seen
        report('dup', { closed_reason: 'duplicate' }), // told by the duplicate link
        report('dupNotDup', {}), // a duplicate link on a non-duplicate close tells nothing about the close
        report('expired', { closed_reason: 'expired_no_progress', closed_at: null, updated_at: ago(5) }), // closed before the stamp existed
        report('agent', { reporter_kind: 'agent' }), // not an end user
        report('fixed', { status: 'fixed', closed_at: null }), // a fix
        report('old', { closed_at: ago(45), updated_at: ago(45) }),
      ],
      reporter_notifications: [
        notice('told', 'dismissed'),
        notice('held', 'dismissed', 'held'),
        notice('dup', 'duplicate_linked'),
        notice('dupNotDup', 'duplicate_linked'),
        notice('expired', 'classified'),
      ],
      classification_evaluations: [],
      prompt_versions: [],
    }, { rpc: () => [] })
    const inputs = await healthDb.loadPromiseHealthInputs(db as never, P)
    expect(inputs.userCloses).toHaveLength(5)
    const m = health.buildPromiseHealth(inputs).promises.find((p) => p.promise === 'N3')!.metrics.find((x) => x.id === 'closed_untold')!
    expect(m).toMatchObject({ value: 3, of: 5, state: 'needs_you', detail: { expired: 1, false_alarm: 2, other: 0 } })
  })

  it('Home waits for 10 grades before it raises the row', () => {
    expect(judgeAgreementNeedsYou({ graded: 9, agreed: 0 })).toBe(false)
    expect(judgeAgreementNeedsYou({ graded: 10, agreed: 7 })).toBe(true)
    expect(diagnosisAgreement([{ created_at: ago(1), classification_agreed: null }, { created_at: ago(3), classification_agreed: false }])).toEqual({ graded: 2, agreed: 1, lastAt: expect.any(String) })
  })
})
