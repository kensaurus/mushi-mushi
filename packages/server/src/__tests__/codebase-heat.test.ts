/**
 * FILE: packages/server/src/__tests__/codebase-heat.test.ts
 * PURPOSE: "Where the bugs are" (B5, 2026-12-02). Pins how open reports,
 *          fix attempts and findings land on indexed files: frames by
 *          whole-segment suffix (same rule as the diagram overlay), fix files
 *          by exact path, one count per report per file, and reports that hit
 *          nothing counted as unplaced instead of dropped silently.
 */
import { describe, expect, it } from 'vitest'
import {
  buildCodebaseHeat,
  frameMatcher,
  type HeatReportInput,
} from '../../supabase/functions/_shared/codebase-heat.ts'

const FILES = [
  { path: 'apps/web/src/lib/price.ts', lines: 120 },
  { path: 'apps/web/src/pages/Cart.tsx', lines: 300 },
  { path: 'apps/api/src/lib/price.ts', lines: 80 },
  { path: 'apps/web/src/index.ts', lines: 10 },
  { path: 'packages/ui/src/index.ts', lines: 40 },
]

function report(id: string, framePaths: string[], fixFiles: string[] = []): HeatReportInput {
  return { id, summary: `report ${id}`, severity: 'high', status: 'new', framePaths, fixFiles }
}

describe('frameMatcher', () => {
  const match = frameMatcher(FILES.map((f) => f.path))

  it('matches by whole path segments, never a partial filename', () => {
    expect(match(['src/pages/Cart.tsx'])).toEqual(['apps/web/src/pages/Cart.tsx'])
    expect(match(['ages/Cart.tsx'])).toEqual([])
  })

  it('takes every file a multi-segment frame fits, and a bare filename only when it is unique', () => {
    expect(match(['lib/price.ts']).sort()).toEqual(['apps/api/src/lib/price.ts', 'apps/web/src/lib/price.ts'])
    expect(match(['price.ts'])).toEqual([])
    expect(match(['Cart.tsx'])).toEqual(['apps/web/src/pages/Cart.tsx'])
  })
})

describe('buildCodebaseHeat', () => {
  it('counts each open report once per file it points at, through frames or fix files', () => {
    const heat = buildCodebaseHeat({
      files: FILES,
      openReports: [
        // Frame and fix both name Cart.tsx: still one report on that file.
        report('r1', ['src/pages/Cart.tsx', 'web/src/lib/price.ts'], ['apps/web/src/pages/Cart.tsx']),
        report('r2', ['src/pages/Cart.tsx']),
        // Only a fix file, written with a leading ./
        report('r3', [], ['./packages/ui/src/index.ts']),
        // Nothing indexed: a vendor frame.
        report('r4', ['node_modules/react-dom/cjs/react-dom.development.js']),
      ],
      fixAttempts: [],
      findings: [],
    })
    const at = (p: string) => heat.reports[heat.paths.indexOf(p)]
    expect(at('apps/web/src/pages/Cart.tsx')).toBe(2)
    expect(at('apps/web/src/lib/price.ts')).toBe(1)
    expect(at('apps/api/src/lib/price.ts')).toBe(0)
    expect(at('packages/ui/src/index.ts')).toBe(1)
    expect(heat.unplaced_reports).toBe(1)
    expect(heat.report_list.map((r) => r.id)).toEqual(['r1', 'r2', 'r3'])
    expect(heat.report_list[0].paths.map((i) => heat.paths[i])).toEqual([
      'apps/web/src/lib/price.ts',
      'apps/web/src/pages/Cart.tsx',
    ])
  })

  it('sorts paths, keeps lines aligned with them, and counts fix attempts and findings per file', () => {
    const heat = buildCodebaseHeat({
      files: FILES,
      openReports: [],
      fixAttempts: [
        { files_changed: ['apps/web/src/lib/price.ts', 'apps/web/src/lib/price.ts', 'not/indexed.ts'] },
        { files_changed: ['apps/web/src/lib/price.ts'] },
        { files_changed: null },
      ],
      findings: [{ file_path: 'apps/web/src/pages/Cart.tsx' }, { file_path: null }, { file_path: 'gone.ts' }],
    })
    expect(heat.paths).toEqual([...heat.paths].sort())
    expect(heat.lines[heat.paths.indexOf('apps/web/src/pages/Cart.tsx')]).toBe(300)
    expect(heat.fixes[heat.paths.indexOf('apps/web/src/lib/price.ts')]).toBe(2)
    expect(heat.findings[heat.paths.indexOf('apps/web/src/pages/Cart.tsx')]).toBe(1)
    expect(heat.findings.reduce((a, b) => a + b, 0)).toBe(1)
  })

  it('works for an empty index: every report is unplaced', () => {
    const heat = buildCodebaseHeat({ files: [], openReports: [report('r1', ['a/b.ts'])], fixAttempts: [], findings: [] })
    expect(heat).toMatchObject({ paths: [], lines: [], reports: [], report_list: [], unplaced_reports: 1 })
  })

  it('stays fast on a 9,000-file repo with 500 reports', () => {
    const files = Array.from({ length: 9000 }, (_, i) => ({ path: `apps/app${i % 30}/src/f${i}.ts`, lines: 50 }))
    const reports = Array.from({ length: 500 }, (_, i) =>
      report(`r${i}`, Array.from({ length: 15 }, (_, j) => `src/f${(i * 15 + j) % 9000}.ts`)),
    )
    const t0 = performance.now()
    const heat = buildCodebaseHeat({ files, openReports: reports, fixAttempts: [], findings: [] })
    expect(performance.now() - t0).toBeLessThan(1500)
    expect(heat.unplaced_reports).toBe(0)
  })
})
