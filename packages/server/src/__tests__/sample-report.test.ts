/**
 * FILE: packages/server/src/__tests__/sample-report.test.ts
 * PURPOSE: The labelled sample bug every new project starts with
 *          (_shared/sample-report.ts): it carries a full written diagnosis
 *          for the bug page, says "Sample" where a person reads it, and is
 *          left out of every count, the activation steps and the funnel.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isActivationCandidate } from '../../supabase/functions/_shared/activation.ts'
import { computeActivationSteps, type StepReportRow } from '../../supabase/functions/_shared/activation-steps.ts'
import { isNonRealReport, isNotFirstReportSource } from '../../supabase/functions/_shared/first-report.ts'
import {
  isSampleReport,
  recentReportCounts,
  SAMPLE_REPORT_METADATA_SOURCE,
  SAMPLE_REPORT_OR_FILTER,
  sampleReportRow,
  seedSampleReport,
} from '../../supabase/functions/_shared/sample-report.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const NOW = new Date('2026-11-30T12:00:00Z')

describe('sampleReportRow', () => {
  const row = sampleReportRow(P, NOW) as Record<string, any>

  it('is labelled Sample where a person reads it', () => {
    expect(row.title).toMatch(/^Sample: /)
    expect(row.summary).toMatch(/^Sample /)
    expect(String(row.description).split('\n')[0]).toMatch(/^Sample bug: this is an example, not a report from your app/)
  })

  it('carries a ready diagnosis in every column the bug page reads', () => {
    expect(row.status).toBe('classified')
    expect(row.stage2_model).toBe('precomputed')
    expect(row.stage1_classification).toBeTruthy()
    expect(row.stage2_analysis.rootCause).toMatch(/ProfileForm\.tsx at line 42/)
    expect(row.stage2_analysis.suggestedFix).toBeTruthy()
    expect(row.stage2_analysis.reproductionSteps.length).toBeGreaterThan(0)
    expect(row.severity).toBe('medium')
    expect(row.component).toBe('ProfileForm')
  })

  it('is marked as the sample, filed as api (not an end-user source), with the NOT NULL reporter hash set', () => {
    expect(row.project_id).toBe(P)
    expect(row.custom_metadata.source).toBe(SAMPLE_REPORT_METADATA_SOURCE)
    expect(row.source).toBe('api')
    expect(row.reporter_token_hash).toBe('mushi-sample')
    expect(row.reporter_user_id).toBeUndefined()
    expect(row.created_at).toBe(NOW.toISOString())
    expect(row.console_logs[0].timestamp).toBe(NOW.getTime() - 4_000)
  })

  it('is not the console test report: a test report can sit beside it', () => {
    expect(row.stage2_prompt_version).toBe('fixture:sample-save-button')
    expect(row.title).not.toMatch(/iPad/)
  })
})

describe('the sample is excluded everywhere', () => {
  const sampleMeta = { source: SAMPLE_REPORT_METADATA_SOURCE }

  it('isSampleReport reads the report row', () => {
    expect(isSampleReport({ custom_metadata: sampleMeta })).toBe(true)
    expect(isSampleReport(sampleReportRow(P, NOW))).toBe(true)
    expect(isSampleReport({ custom_metadata: { source: 'admin_test_report' } })).toBe(false)
    expect(isSampleReport({ custom_metadata: null })).toBe(false)
    expect(isSampleReport({})).toBe(false)
    expect(isSampleReport(null)).toBe(false)
    // The metadata object itself is not a report: it has no custom_metadata.
    expect(isSampleReport(sampleMeta as never)).toBe(false)
  })

  it('is a non-real report, never a first report, never an activation candidate', () => {
    expect(isNonRealReport(sampleMeta)).toBe(true)
    expect(isNotFirstReportSource(sampleMeta)).toBe(true)
    // Even if someone filed it as a widget report from a deployed URL.
    expect(isActivationCandidate({ id: 's', source: 'widget', custom_metadata: sampleMeta, url: 'https://app.example.com/' })).toBe(false)
  })

  it('never reaches A1, A2 or A3', () => {
    const sample: StepReportRow = {
      id: 's',
      created_at: NOW.toISOString(),
      source: 'widget',
      custom_metadata: sampleMeta,
      url: 'http://localhost:5173/',
      reporter_user_id: 'u1',
      has_diagnosis: true,
    }
    const steps = computeActivationSteps({ ownReports: [sample], outsideReports: [sample], firstMergedAt: null, memberIds: new Set(['u1']) })
    expect(steps.a1.done).toBe(false)
    expect(steps.a2.done).toBe(false)
  })

  it('SAMPLE_REPORT_OR_FILTER keeps reports with no source and other sources, drops only the sample', async () => {
    const db = makeFakeDb({
      reports: [
        { id: 'plain', project_id: P, custom_metadata: null },
        { id: 'no-source', project_id: P, custom_metadata: { foo: 1 } },
        { id: 'test', project_id: P, custom_metadata: { source: 'admin_test_report' } },
        { id: 'sample', project_id: P, custom_metadata: sampleMeta },
      ],
    })
    const { data } = await (db as any).from('reports').select('id').eq('project_id', P).or(SAMPLE_REPORT_OR_FILTER)
    expect((data as Array<{ id: string }>).map((r) => r.id).sort()).toEqual(['no-source', 'plain', 'test'])
  })
})

describe('seedSampleReport', () => {
  it('inserts one sample row', async () => {
    const db = makeFakeDb({ reports: [] })
    expect(await seedSampleReport(db as never, P, NOW)).toBeNull()
    const { data } = await (db as any).from('reports').select('id, custom_metadata').eq('project_id', P)
    expect(data).toHaveLength(1)
    expect((data as Array<{ custom_metadata: { source: string } }>)[0].custom_metadata.source).toBe('mushi_sample')
  })

  it('never throws: a failed insert returns its message so project creation goes on', async () => {
    const failing = { from: () => ({ insert: async () => ({ error: { message: 'boom' } }) }) }
    expect(await seedSampleReport(failing as never, P, NOW)).toBe('boom')
    const throwing = { from: () => { throw new Error('down') } }
    expect(await seedSampleReport(throwing as never, P, NOW)).toBe('down')
  })
})

// The Bugs counts and the portfolio's open count leave the sample out, but the
// Bugs list must keep it: it is what makes a new project's bug page not empty,
// and the list is where it is dismissed. Read from the route source because the
// routes need Deno to run.
describe('Bugs counts leave the sample out; the Bugs list keeps it', () => {
  const ROUTES = resolve(dirname(fileURLToPath(import.meta.url)), '../../supabase/functions/api/routes')
  const reportsSrc = readFileSync(resolve(ROUTES, 'reports.ts'), 'utf8')
  const portfolioSrc = readFileSync(resolve(ROUTES, 'portfolio.ts'), 'utf8')
  const between = (src: string, start: string, end: string) => {
    const from = src.indexOf(start)
    expect(from, start).toBeGreaterThan(-1)
    const to = src.indexOf(end, from + start.length)
    expect(to, end).toBeGreaterThan(from)
    return src.slice(from, to)
  }
  const filterCalls = (body: string) => body.split('.or(SAMPLE_REPORT_OR_FILTER)').length - 1

  it('/reports/stats (all apps): every count and the latest report', () => {
    const body = between(reportsSrc, 'async function unpinnedReportStats(', 'const hasIngest')
    expect(body).toMatch(/const inProjects = \(\) =>\s+db\.from\('reports'\)[^;]*\.or\(SAMPLE_REPORT_OR_FILTER\);/)
    expect(filterCalls(body)).toBe(2)
  })

  it('/reports/stats (one app): the 14-day rows and the all-time count', () => {
    const body = between(reportsSrc, "app.get('/v1/admin/reports/stats'", "app.get('/v1/admin/reports/severity-stats'")
    // inProjects() lives in unpinnedReportStats; here the two pinned reads.
    expect(filterCalls(body)).toBe(2)
  })

  it('/reports/severity-stats: the one read that every number comes from', () => {
    const body = between(reportsSrc, "app.get('/v1/admin/reports/severity-stats'", "app.get('/v1/admin/reports'")
    expect(body.split(".from('reports')").length - 1).toBe(1)
    expect(filterCalls(body)).toBe(1)
  })

  it('the Bugs list itself does not filter the sample', () => {
    const body = between(reportsSrc, "app.get('/v1/admin/reports', ", "app.get('/v1/admin/reports/:id'")
    expect(body).not.toContain('SAMPLE_REPORT_OR_FILTER')
  })

  it("the portfolio's open-report count reads THE open bugs, which leave the sample out (open-bugs.ts, 2026-12-01)", () => {
    const body = between(portfolioSrc, 'async function loadOpenReports(', 'return out\n}')
    expect(body).toMatch(/openBugsAndUpdatesQuery</)
  })
})

describe('recentReportCounts (MCP account overview)', () => {
  it('counts the sample apart from real reports, per project', () => {
    const counts = recentReportCounts([
      { project_id: 'p1', metadata_source: null },
      { project_id: 'p1', metadata_source: 'sdk' },
      { project_id: 'p1', metadata_source: SAMPLE_REPORT_METADATA_SOURCE },
      { project_id: 'p2', metadata_source: SAMPLE_REPORT_METADATA_SOURCE },
      { project_id: null, metadata_source: null },
    ])
    expect(counts).toEqual({ recent: { p1: 2 }, sample: { p1: 1, p2: 1 } })
  })
})
