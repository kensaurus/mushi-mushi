import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'

import {
  firstRealReportId,
  FULL_DIAGNOSIS_FIRST_REAL_REPORTS,
  isEarlyRealReport,
  isFirstRealReport,
  isNonRealReport,
  isNotFirstReportSource,
  NON_REAL_REPORT_SOURCES,
  NOT_FIRST_REPORT_SOURCES,
} from '../../_shared/first-report.ts'

const real = (id: string) => ({ id, custom_metadata: { source: 'widget' } })
const test = (id: string) => ({ id, custom_metadata: { source: 'admin_test_report' } })
const seed = (id: string) => ({ id, custom_metadata: { source: 'mushi-marketing-seed' } })
const filed = (id: string) => ({ id, custom_metadata: { source: 'admin_file', filed_via: 'api_key' } })

Deno.test('the only real report on a project is its first', () => {
  assertEquals(isFirstRealReport([real('a')], 'a'), true)
})

Deno.test('a project that already had real reports does not re-activate', () => {
  // The bug this guards: a project with pre-existing reports getting a
  // "first report" stamped at its first report after the emitter shipped.
  assertEquals(isFirstRealReport([real('old'), real('new')], 'new'), false)
})

Deno.test('console test reports and the demo seed never count as the first', () => {
  assertEquals(isFirstRealReport([test('t1'), seed('s1'), real('r1')], 'r1'), true)
  assertEquals(isFirstRealReport([test('t1'), real('r1')], 't1'), false)
})

Deno.test('concurrent first reports agree on a single winner', () => {
  // Both ingests read the same (created_at, id)-ordered list; exactly one wins.
  const oldest = [real('a'), real('b')]
  const winners = ['a', 'b'].filter((id) => isFirstRealReport(oldest, id))
  assertEquals(winners, ['a'])
})

Deno.test('reports with no source metadata are real', () => {
  assertEquals(isNonRealReport(null), false)
  assertEquals(isNonRealReport({}), false)
  assertEquals(isFirstRealReport([{ id: 'x', custom_metadata: null }], 'x'), true)
})

Deno.test('no rows means no first report (e.g. read-after-write lag)', () => {
  assertEquals(isFirstRealReport([], 'a'), false)
})

Deno.test('the skip list matches the company funnel RPC exclusions', () => {
  // is_activation_candidate_report() skips the first three (migration 20261130182000 added the sample bug).
  // The row behind an upkeep pull request has the source 'skill_run', which that function never takes.
  assertEquals([...NON_REAL_REPORT_SOURCES].sort(), ['admin_test_report', 'mushi-marketing-seed', 'mushi_sample', 'upkeep'])
})

// ── fast-filter: the first real report always gets the Stage-2 diagnosis ──

Deno.test('only the very first real report is forced to Stage 2 by default', () => {
  assertEquals(FULL_DIAGNOSIS_FIRST_REAL_REPORTS, 1)
  const oldest = [real('a'), real('b')]
  assertEquals(isEarlyRealReport(oldest, 'a'), true)
  assertEquals(isEarlyRealReport(oldest, 'b'), false)
})

Deno.test('the console test report never counts toward or uses the first-report slot', () => {
  const oldest = [test('t1'), seed('s1'), real('r1'), real('r2')]
  assertEquals(isEarlyRealReport(oldest, 'r1'), true)
  assertEquals(isEarlyRealReport(oldest, 'r2'), false)
  // A test report whose precomputed write failed reaches fast-filter itself.
  assertEquals(isEarlyRealReport(oldest, 't1'), false)
})

Deno.test('a report outside the rows read stays on the normal path', () => {
  assertEquals(isEarlyRealReport([real('a')], 'zzz'), false)
  assertEquals(isEarlyRealReport([], 'a'), false)
})

Deno.test('the slot widens with the limit', () => {
  const oldest = [real('a'), test('t'), real('b'), real('c')]
  assertEquals(['a', 'b', 'c'].filter((id) => isEarlyRealReport(oldest, id, 2)), ['a', 'b'])
})

// ── retention-sweep: the first real report is the one kept ──

Deno.test('firstRealReportId skips test and seed rows', () => {
  assertEquals(firstRealReportId([test('t1'), seed('s1'), real('r1'), real('r2')]), 'r1')
  assertEquals(firstRealReportId([test('t1')]), null)
  assertEquals(firstRealReportId([]), null)
})

Deno.test('a hand-filed report (admin_file) is real work but never the activation first report', () => {
  // It keeps judge sampling and the known-issues lookup...
  assertEquals(isNonRealReport(filed('f1').custom_metadata), false)
  assertEquals(NON_REAL_REPORT_SOURCES.has('admin_file'), false)
  // ...but the app's first user report is still the first one.
  assertEquals(NOT_FIRST_REPORT_SOURCES.has('admin_file'), true)
  assertEquals(isNotFirstReportSource(filed('f1').custom_metadata), true)
  assertEquals(isFirstRealReport([filed('f1'), real('r1')], 'r1'), true)
  assertEquals(isFirstRealReport([filed('f1'), real('r1')], 'f1'), false)
  assertEquals(firstRealReportId([filed('f1'), test('t1'), real('r1')]), 'r1')
  assertEquals(isEarlyRealReport([filed('f1'), real('r1')], 'r1'), true)
  assertEquals(isEarlyRealReport([filed('f1'), real('r1')], 'f1'), false)
})

