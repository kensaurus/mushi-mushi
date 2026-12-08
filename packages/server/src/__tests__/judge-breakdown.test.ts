/**
 * FILE: judge-breakdown.test.ts
 * PURPOSE: The judge's grade of how the experience broke (ADR 0131, N7): the schema with and
 *          without the new fields, what judge-batch stores in suggested_correction, the prompt,
 *          the golden-set scoring, and the Judge stats rate.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { breakdownGrade, correctionWithBreakdown, storedBreakdownAgreed } from '../../supabase/functions/_shared/judge-breakdown.ts'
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

  it('asks PostgREST for suggested_correction->breakdown->agreed', async () => {
    const recorder = createRecorder(() => ({ data: [] }))
    db = recorder.db as unknown as FakeDb
    await app.request('/v1/admin/judge/stats')
    const q = recorder.queries.find((x) => x.table === 'classification_evaluations' && String(x.columns ?? '').includes('classification_agreed, report_id'))
    expect(q?.columns).toContain('eb_agreed:suggested_correction->breakdown->agreed')
  })
})
