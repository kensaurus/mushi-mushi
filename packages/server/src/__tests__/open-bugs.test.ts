/**
 * FILE: packages/server/src/__tests__/open-bugs.test.ts
 * PURPOSE: THE open bugs (_shared/open-bugs.ts), one query for every count
 *          of them. Regression guard for the live walk of 2026-12-01
 *          (glot.it): the sidebar said "2 critical" (filed in 30 days, both
 *          fixed), the Bugs chips "High 145" (every status), the tiles
 *          "High 0" (14 days) and Home "High 34", on one app at once.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  OPEN_REPORT_STATUSES,
  REAL_REPORT_OR_FILTER,
  openBugsQuery,
  openCriticalByProject,
  tallyOpenBugs,
} from '../../supabase/functions/_shared/open-bugs.ts'

function recordingDb() {
  const calls: Array<[string, ...unknown[]]> = []
  const chain: Record<string, (...a: unknown[]) => unknown> = {}
  for (const m of ['in', 'eq', 'or', 'is']) {
    chain[m] = (...a: unknown[]) => {
      calls.push([m, ...a])
      return chain
    }
  }
  const db = {
    from: (t: string) => {
      calls.push(['from', t])
      return {
        select: (cols: string, opts?: unknown) => {
          calls.push(['select', cols, opts])
          return chain
        },
      }
    },
  }
  return { db, calls }
}

describe('openBugsQuery', () => {
  it('reads bugs only, from the app, in an open status, any age', () => {
    const { db, calls } = recordingDb()
    openBugsQuery(db, ['p1'], { count: true })
    expect(calls).toEqual([
      ['from', 'reports'],
      ['select', 'id', { count: 'exact', head: true }],
      ['in', 'project_id', ['p1']],
      ['eq', 'lane', 'bug'],
      ['in', 'status', OPEN_REPORT_STATUSES],
      ['or', REAL_REPORT_OR_FILTER],
    ])
    // No time window: an old open bug is still open.
    expect(calls.some(([m, col]) => m !== 'from' && col === 'created_at')).toBe(false)
  })

  it('rowCount returns the rows with an exact total, for a paged per-app read (Apps page 222 vs Home 106, 2026-12-01)', () => {
    const { db, calls } = recordingDb()
    openBugsQuery(db, ['p1', 'p2'], { columns: 'id, project_id', rowCount: 'exact' })
    expect(calls.slice(0, 2)).toEqual([
      ['from', 'reports'],
      ['select', 'id, project_id', { count: 'exact' }],
    ])
    expect(calls).toContainEqual(['eq', 'lane', 'bug'])
    expect(calls).toContainEqual(['or', REAL_REPORT_OR_FILTER])
  })

  it('leaves fixing, fixed and dismissed out, and keeps the legacy open spellings', () => {
    expect(OPEN_REPORT_STATUSES).not.toContain('fixing')
    expect(OPEN_REPORT_STATUSES).not.toContain('fixed')
    expect(OPEN_REPORT_STATUSES).not.toContain('dismissed')
    for (const s of ['new', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened']) expect(OPEN_REPORT_STATUSES).toContain(s)
  })

  it('excludes the sample bug, test reports and seeds', () => {
    for (const s of ['mushi_sample', 'admin_test_report', 'mushi-marketing-seed']) expect(REAL_REPORT_OR_FILTER).toContain(s)
  })
})

describe('tallies', () => {
  it('counts by severity, anything else unrated', () => {
    expect(tallyOpenBugs([{ severity: 'high' }, { severity: 'High' }, { severity: null }, { severity: 'major' }, { severity: 'critical' }])).toEqual({
      critical: 1,
      high: 2,
      medium: 0,
      low: 0,
      unrated: 2,
      total: 5,
    })
  })

  it('counts open critical bugs per app', () => {
    const m = openCriticalByProject([
      { project_id: 'a', severity: 'critical' },
      { project_id: 'a', severity: 'critical' },
      { project_id: 'b', severity: 'high' },
    ])
    expect(m.get('a')).toBe(2)
    expect(m.get('b')).toBeUndefined()
  })
})

describe('every open-bug count reads the one query', () => {
  const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase/functions/api/routes', f), 'utf8')

  it("Home's open-bug bar, the Bugs chips' Open counts and the critical badge", () => {
    expect(read('project-home.ts')).toMatch(/openBugsQuery</)
    expect(read('dashboard.ts')).toMatch(/openBugsQuery</)
    expect(read('projects-crud.ts')).toMatch(/openBugsQuery</)
  })

  it("the Apps page's per-app open bugs and Pipeline's waiting bugs use the same rule (live walk 2026-12-01)", () => {
    expect(read('portfolio.ts')).toMatch(/openBugsQuery</)
    expect(read('portfolio.ts')).not.toMatch(/SAMPLE_REPORT_OR_FILTER/)
    expect(read('pipeline.ts')).toMatch(/\.or\(REAL_REPORT_OR_FILTER\)/)
    // Reports behind fix attempts are titles only, never counted as waiting.
    expect(read('pipeline.ts')).toMatch(/titleReports: fixReports/)
  })

  it('Releases counts "Marked fixed, all time" as the Bugs Fixed chip does', () => {
    const src = read('releases.ts')
    expect(src).toMatch(/FIXED_REPORT_STATUSES/)
    expect(src).not.toMatch(/\.eq\('status', 'fixed'\)/)
  })

  it('api/shared.ts keeps no second copy of the open statuses', () => {
    const shared = readFileSync(resolve(__dirname, '../../supabase/functions/api/shared.ts'), 'utf8')
    expect(shared).toMatch(/export \{ OPEN_REPORT_STATUSES \} from '\.\.\/_shared\/open-bugs\.ts'/)
    expect(shared).not.toMatch(/export const OPEN_REPORT_STATUSES/)
  })
})
