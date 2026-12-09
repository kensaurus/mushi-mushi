/**
 * FILE: judge-breakdown.test.ts
 * PURPOSE: The judge's grade of how the experience broke (ADR 0131, N7): the schema with and
 *          without the new fields, what judge-batch stores in suggested_correction, the prompt,
 *          the golden-set scoring, and the Judge stats rate; and the check against people
 *          (stage 2's breakdown against a person's correction, ADR 0133).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { breakdownGrade, correctionWithBreakdown, personAgreement, stage2VersusPerson, storedBreakdownAgreed } from '../../supabase/functions/_shared/judge-breakdown.ts'
import { buildJudgeUserPrompt, judgeSchema, type JudgeReportInput } from '../../supabase/functions/_shared/judge-prompt.ts'
import { scoreGoldenCase, type GoldenCase } from '../../supabase/functions/_shared/prompt-golden.ts'
import { EB_CODES } from '../../supabase/functions/_shared/experience-breakdown.ts'
import { graderPatch, isSubstantiveDisagreement } from '../../supabase/functions/_shared/judge-review.ts'
import judgeSet from '../../supabase/functions/_shared/prompt-golden/judge.json'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { createFakeDb as createRecorder } from './__stubs__/fake-query-recorder.ts'

const BASE = {
  accuracy: 0.9,
  severity_calibration: 0.8,
  component_tagging: 0.7,
  repro_quality: 0.6,
  classification_agreed: true,
  reasoning: 'Fine.',
  suggested_correction: null,
  disagreement_reason: null,
}

describe('judgeSchema breakdown fields', () => {
  it('parses an answer with the new fields', () => {
    const r = judgeSchema.safeParse({ ...BASE, breakdown_agreed: false, suggested_breakdown: 'mis' })
    expect(r.success).toBe(true)
  })

  it('accepts null for both (no breakdown named)', () => {
    expect(judgeSchema.safeParse({ ...BASE, breakdown_agreed: null, suggested_breakdown: null }).success).toBe(true)
  })

  it('refuses a code that is not in the taxonomy', () => {
    expect(judgeSchema.safeParse({ ...BASE, breakdown_agreed: false, suggested_breakdown: 'crash' }).success).toBe(false)
  })

  it('an older answer without the fields parses and stores no breakdown', () => {
    expect(judgeSchema.safeParse(BASE).success).toBe(true)
    expect(breakdownGrade(BASE as never, 'dead')).toBeNull()
  })
})

describe('breakdownGrade', () => {
  it('ignores the answer when the report has no eb_primary', () => {
    expect(breakdownGrade({ breakdown_agreed: true, suggested_breakdown: null }, null)).toBeNull()
    expect(breakdownGrade({ breakdown_agreed: false, suggested_breakdown: 'mis' }, 'not-a-code')).toBeNull()
  })

  it('records agreement with the graded code and no suggestion', () => {
    expect(breakdownGrade({ breakdown_agreed: true, suggested_breakdown: 'mis' }, 'dead')).toEqual({ graded: 'dead', agreed: true, suggested: null })
  })

  it('keeps a valid suggestion on a disagreement and drops an invalid one', () => {
    expect(breakdownGrade({ breakdown_agreed: false, suggested_breakdown: 'mis' }, 'wait')).toEqual({ graded: 'wait', agreed: false, suggested: 'mis' })
    expect(breakdownGrade({ breakdown_agreed: false, suggested_breakdown: 'crash' }, 'wait')).toEqual({ graded: 'wait', agreed: false, suggested: null })
  })

  it('a disagreement that suggests the same code counts as agreement', () => {
    expect(breakdownGrade({ breakdown_agreed: false, suggested_breakdown: 'dup' }, 'dup')).toEqual({ graded: 'dup', agreed: true, suggested: null })
  })
})

describe('what judge-batch writes to suggested_correction', () => {
  const grade = { graded: 'wait' as const, agreed: false, suggested: 'mis' as const }

  it('no grade: the correction as before (null stays null)', () => {
    expect(correctionWithBreakdown(null, null)).toBeNull()
    expect(correctionWithBreakdown({ category: 'slow', severity: null, component: null }, null)).toEqual({ category: 'slow', severity: null, component: null })
  })

  it('merges the grade into an existing correction', () => {
    expect(correctionWithBreakdown({ category: 'slow', severity: 'medium', component: null }, grade)).toEqual({
      category: 'slow',
      severity: 'medium',
      component: null,
      breakdown: grade,
    })
  })

  it('an agreed classification with a grade stores the breakdown only', () => {
    expect(correctionWithBreakdown(null, grade)).toEqual({ breakdown: grade })
  })

  it('the review step and the badge read the stored jsonb as before', () => {
    const stored = correctionWithBreakdown(null, grade)
    expect(graderPatch(stored, { category: 'bug', severity: 'high', component: 'X' })).toBeNull()
    expect(isSubstantiveDisagreement({ classification_agreed: true, disagreement_reason: null, suggested_correction: stored }, 'high')).toBe(false)
    const withSeverity = correctionWithBreakdown({ category: null, severity: 'low', component: null }, grade)
    expect(graderPatch(withSeverity, { category: 'bug', severity: 'high', component: 'X' })).toEqual({ severity: 'low' })
  })

  it('reads the stored agreement back from the JSON path', () => {
    expect(storedBreakdownAgreed(true)).toBe(true)
    expect(storedBreakdownAgreed(false)).toBe(false)
    expect(storedBreakdownAgreed(null)).toBeNull()
    expect(storedBreakdownAgreed('true')).toBeNull()
  })
})

describe('the judge user prompt', () => {
  const report: JudgeReportInput = {
    description: 'The widget said Sent but support never got it.',
    user_category: 'bug',
    category: 'bug',
    severity: 'high',
    summary: 'False sent state',
    component: 'Widget',
    confidence: 0.9,
    stage2_analysis: {},
    reproduction_steps: [],
    console_logs: [],
  }

  it('names the code inside the classification block and asks with the decision order', () => {
    const p = buildJudgeUserPrompt({ ...report, eb_primary: 'wait', eb_secondary: 'mis' })
    const block = p.slice(p.indexOf('<pipeline_output'), p.indexOf('</pipeline_output>'))
    expect(block).toContain('How the experience broke: wait, secondary mis')
    expect(p).toContain('Decision order')
    for (const code of EB_CODES) expect(p).toContain(`${code} (`)
    expect(p).toContain('does not change classification_agreed')
  })

  it('without a code: asks for nulls and lists no codes', () => {
    const p = buildJudgeUserPrompt(report)
    expect(p).not.toContain('How the experience broke')
    expect(p).not.toContain('Decision order')
    expect(p).toContain('set breakdown_agreed and suggested_breakdown to null')
  })

  it('an invalid stored code is treated as none', () => {
    expect(buildJudgeUserPrompt({ ...report, eb_primary: '<script>' })).not.toContain('How the experience broke')
  })
})

describe('judge golden set (ADR 0089)', () => {
  const cases = (judgeSet as { cases: GoldenCase[] }).cases

  it('every breakdown case is synthetic, on example.test, and names a valid code', () => {
    const bd = cases.filter((c) => typeof c.expected.breakdown_agreed === 'boolean')
    expect(bd.length).toBeGreaterThanOrEqual(4)
    expect(bd.some((c) => c.expected.breakdown_agreed === false)).toBe(true)
    for (const c of bd) {
      expect(EB_CODES).toContain(c.input.eb_primary as string)
      const urls = JSON.stringify(c.input).match(/https?:\/\/[^\s"]+/g) ?? []
      for (const u of urls) expect(new URL(u).hostname.endsWith('example.test')).toBe(true)
    }
  })

  it('a breakdown case scores half for each label', () => {
    const c: GoldenCase = { id: 'x', input: {}, expected: { agreed: true, breakdown_agreed: false } }
    expect(scoreGoldenCase('judge', c, { classification_agreed: true, breakdown_agreed: false })).toMatchObject({ score: 1, passed: true })
    expect(scoreGoldenCase('judge', c, { classification_agreed: true, breakdown_agreed: true })).toMatchObject({ score: 0.5, passed: false })
    expect(scoreGoldenCase('judge', c, { classification_agreed: true, breakdown_agreed: null })).toMatchObject({ score: 0.5, passed: false })
  })

  it('an older case scores as before, whatever the breakdown answer', () => {
    const c: GoldenCase = { id: 'y', input: {}, expected: { agreed: false } }
    expect(scoreGoldenCase('judge', c, { classification_agreed: false, breakdown_agreed: true })).toEqual({ id: 'y', score: 1, passed: true, got: { agreed: false } })
  })
})

// ── Agreement with people ───────────────────────────────────────────────────

describe('stage2VersusPerson / personAgreement', () => {
  const SINCE = Date.parse('2026-12-01T00:00:00.000Z')
  const IN = '2026-12-05T00:00:00.000Z'
  const person = (from: string | null, to: string, extra: Record<string, unknown> = {}) => ({ from, to, by: 'person', reason: null, at: IN, ...extra })

  it('pairs the label stage 2 set with the person’s final label', () => {
    expect(stage2VersusPerson({ relabels: [person('exp', 'dead', { from_source: 'stage2' })] }, SINCE)).toEqual({ stage2: 'exp', person: 'dead' })
    // Two corrections: the first says what stage 2 had, the last is the person's answer.
    const twice = [person('exp', 'dead', { from_source: 'stage2' }), person('dead', 'exp', { from_source: 'person' })]
    expect(stage2VersusPerson({ relabels: twice }, SINCE)).toEqual({ stage2: 'exp', person: 'exp' })
  })

  it('leaves out a label a Signals rule set, a report with no label, and corrections outside the window', () => {
    expect(stage2VersusPerson({ relabels: [person('ack', 'dup', { from_source: 'signal_rule' })] }, SINCE)).toBeNull()
    expect(stage2VersusPerson({ relabels: [person(null, 'ack')] }, SINCE)).toBeNull()
    expect(stage2VersusPerson({ relabels: [person('exp', 'dead', { from_source: 'stage2', at: '2026-11-01T00:00:00.000Z' })] }, SINCE)).toBeNull()
    expect(stage2VersusPerson({ relabels: [{ from: 'ack', to: 'wait', by: 'stage2', reason: null, at: IN }] }, SINCE)).toBeNull()
    expect(stage2VersusPerson({ relabels: null }, SINCE)).toBeNull()
  })

  it('on rows from before from_source: stage 2 by its relabel, or a report that was never a Signal; else unknown', () => {
    const s2 = { from: 'ack', to: 'dup', by: 'stage2', reason: null, at: '2026-12-02T00:00:00.000Z' }
    expect(stage2VersusPerson({ lane: 'bug', signal_promoted_at: '2026-12-02T00:00:00.000Z', relabels: [s2, person('dup', 'reg')] }, SINCE)).toEqual({ stage2: 'dup', person: 'reg' })
    expect(stage2VersusPerson({ lane: 'bug', signal_promoted_at: null, relabels: [person('mis', 'reg')] }, SINCE)).toEqual({ stage2: 'mis', person: 'reg' })
    // A promoted Signal, or one still on Signals, with no stage 2 relabel: the rule may have set it.
    expect(stage2VersusPerson({ lane: 'bug', signal_promoted_at: '2026-12-02T00:00:00.000Z', relabels: [person('ack', 'wait')] }, SINCE)).toBeNull()
    expect(stage2VersusPerson({ lane: 'signal', relabels: [person('ack', 'wait')] }, SINCE)).toBeNull()
    // A code-audit finding or Sentry signal a fix was taken on is off the Signals lane, but its label may be a rule's.
    expect(stage2VersusPerson({ lane: 'bug', source: 'code_audit', relabels: [person('body', 'exp')] }, SINCE)).toBeNull()
    expect(stage2VersusPerson({ lane: 'bug', signal_kind: 'web_vital', relabels: [person('wait', 'ack')] }, SINCE)).toBeNull()
  })

  it('counts same code and same family over the corrected reports only', () => {
    const rows = [
      { relabels: [person('exp', 'mis', { from_source: 'stage2' })] }, // same family R, other code
      { relabels: [person('ack', 'wait', { from_source: 'stage2' })] }, // same family T
      { relabels: [person('dead', 'body', { from_source: 'stage2' })] }, // F → B
      { relabels: [person('exp', 'dead', { from_source: 'stage2' }), person('dead', 'exp', { from_source: 'person' })] }, // back to stage 2's code
      { relabels: [person('ack', 'dup', { from_source: 'signal_rule' })] }, // not stage 2's: not counted
      { relabels: [] },
    ]
    expect(personAgreement(rows, SINCE)).toEqual({ corrected: 4, sameCode: 1, sameFamily: 3 })
    expect(personAgreement([], SINCE)).toEqual({ corrected: 0, sameCode: 0, sameFamily: 0 })
  })
})

// ── The Judge page's rate ───────────────────────────────────────────────────

const P = '1000000e-0000-4000-8000-000000000000'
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

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerJudgeRoutes } = await import('../../supabase/functions/api/routes/judge.ts')
  app = new Hono()
  registerJudgeRoutes(app as never)
})

describe('GET /v1/admin/judge/stats: agreement on how it broke', () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
  const row = (i: number, extra: Row): Row => ({ id: `e${i}`, project_id: P, report_id: `r${i}`, judge_score: 0.8, classification_agreed: true, created_at: ago(2), ...extra })

  it('reads the JSON path and counts only grades that graded a breakdown, in the recent window', async () => {
    // The in-memory fake returns whole rows, so `eb_agreed` stands in for PostgREST's JSON-path alias.
    db = makeFakeDb(
      {
        classification_evaluations: [
          row(1, { eb_agreed: true }),
          row(2, { eb_agreed: true }),
          row(3, { eb_agreed: false }),
          row(4, {}), // no breakdown graded: never counts
          row(5, { eb_agreed: false, created_at: ago(30) }), // outside the 14 days
        ],
        reports: [],
        prompt_versions: [],
      },
      { rpc: () => [] },
    )
    const res = await app.request('/v1/admin/judge/stats')
    const d = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(d.recentBreakdownGraded).toBe(3)
    expect(d.recentBreakdownAgreed).toBe(2)
  })

  it('returns the agreement with people from reports a person relabelled, over 12 weeks', async () => {
    const corrected = (id: string, relabels: Row[], extra: Row = {}): Row => ({
      id, project_id: P, lane: 'bug', signal_promoted_at: null, updated_at: ago(3), experience: { source: 'person' }, relabels, ...extra,
    })
    const by = (from: string, to: string, at = ago(3)) => ({ from, to, by: 'person', reason: null, at, from_source: 'stage2' })
    // The in-memory fake returns whole rows, so `relabels` stands in for PostgREST's experience->relabels alias.
    db = makeFakeDb(
      {
        classification_evaluations: [row(1, {})],
        reports: [
          corrected('a', [by('exp', 'mis')]),
          corrected('b', [by('ack', 'reg')]),
          corrected('c', [by('ack', 'wait')], { project_id: 'other' }), // another app
          corrected('d', [by('ack', 'wait')], { experience: { source: 'stage2' } }), // not a person's label now
          corrected('e', [by('ack', 'wait', ago(100))], { updated_at: ago(100) }), // older than 12 weeks
        ],
        prompt_versions: [],
      },
      { rpc: () => [] },
    )
    const res = await app.request('/v1/admin/judge/stats')
    const d = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(d.personBreakdown).toEqual({ corrected: 2, sameCode: 0, sameFamily: 1, windowDays: 84, capped: false })
  })

  it('asks PostgREST for the person-set reports and their relabels', async () => {
    const recorder = createRecorder(() => ({ data: [] }))
    db = recorder.db as unknown as FakeDb
    await app.request('/v1/admin/judge/stats')
    const q = recorder.queries.find((x) => x.table === 'reports' && String(x.columns ?? '').includes('relabels'))
    expect(q?.columns).toContain('relabels:experience->relabels')
    expect(q?.filters).toContainEqual({ method: 'eq', args: ['experience->>source', 'person'] })
  })

  it('asks PostgREST for suggested_correction->breakdown->agreed', async () => {
    const recorder = createRecorder(() => ({ data: [] }))
    db = recorder.db as unknown as FakeDb
    await app.request('/v1/admin/judge/stats')
    const q = recorder.queries.find((x) => x.table === 'classification_evaluations' && String(x.columns ?? '').includes('classification_agreed, report_id'))
    expect(q?.columns).toContain('eb_agreed:suggested_correction->breakdown->agreed')
  })
})
