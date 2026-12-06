/**
 * FILE: packages/server/src/__tests__/time-to-first-diagnosis-real-reports.test.ts
 * PURPOSE: The onboarding north-star "time to first diagnosis" must count the
 *          user's first REAL classified report.
 *
 * Why (2026-10-04, REPORT A2): the console's "Send test report" row now
 * carries a Stage-1 object so the report page stops reading it as pending.
 * The route keyed "first diagnosis" on `stage1_classification IS NOT NULL`
 * alone, so the synthetic report would have become everyone's first
 * diagnosis. It must skip non-real sources the way first_report_received does.
 *
 * Reads the route source verbatim (no Deno runtime), like the other
 * route-contract tests here.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const functionsDir = resolve(__dirname, '../../supabase/functions')

describe('time-to-first-diagnosis skips test and seed reports', () => {
  const src = readFileSync(resolve(functionsDir, 'api/routes/onboarding-setup.ts'), 'utf-8')
  const start = src.indexOf("'/v1/admin/onboarding/time-to-first-diagnosis'")
  const route = src.slice(start, src.indexOf('app.get(', start + 1))

  it('filters the classified reports with the shared first-report predicate (fixtures and hand-filed reports)', () => {
    expect(start).toBeGreaterThan(-1)
    expect(src).toContain("import { isNotFirstReportSource } from '../../_shared/first-report.ts'")
    expect(route).toContain("select('id, created_at, custom_metadata')")
    expect(route).toMatch(/\.find\(\(row\) => !isNotFirstReportSource\(row\.custom_metadata\)\)/)
    expect(route).not.toMatch(/\.limit\(1\)\s*\.maybeSingle\(\),\s*\]\);/)
  })

  it('names the first real report and when a test report was diagnosed, so Set up stops waiting on a test (9b7624e6)', () => {
    expect(route).toContain('firstReportId: firstReal?.id ?? null')
    expect(route).toMatch(/testDiagnosisAt = classified\.find\(\(row\) => isNotFirstReportSource\(row\.custom_metadata\)\)/)
    // The no-project answer has the same shape.
    expect(route).toContain('firstReportId: null, testDiagnosisAt: null')
  })

  it('the shared predicate covers the console test report and the marketing seed', () => {
    const shared = readFileSync(resolve(functionsDir, '_shared/first-report.ts'), 'utf-8')
    expect(shared).toContain("'admin_test_report'")
    expect(shared).toContain("'mushi-marketing-seed'")
  })

  it('lifecycle emails count activation with the same set, so hand-filed reports never mark an account activated', async () => {
    // Since 2026-12-06 the tick counts with the funnel's activation rule
    // (realReportsByOwner -> activation.ts), which drops every one of these
    // sources and also localhost / tool URLs.
    const lifecycle = readFileSync(resolve(functionsDir, 'lifecycle-emails/index.ts'), 'utf-8')
    expect(lifecycle).toContain('realReportsByOwner(')
    const { NOT_FIRST_REPORT_SOURCES } = await import('../../supabase/functions/_shared/first-report.ts')
    expect([...NOT_FIRST_REPORT_SOURCES].sort()).toEqual(['admin_file', 'admin_test_report', 'cli_wizard', 'mushi-marketing-seed', 'mushi_sample'])
    const { realReportsByOwner } = await import('../../supabase/functions/_shared/lifecycle-emails.ts')
    const owners = new Map([['p1', 'u1']])
    const handFiled = [...NOT_FIRST_REPORT_SOURCES].map((source, i) => ({
      id: `r${i}`,
      project_id: 'p1',
      source: 'widget',
      custom_metadata: { source },
      url: 'https://app.example.com/',
    }))
    expect(realReportsByOwner(handFiled, owners).get('u1') ?? 0).toBe(0)
  })
})
