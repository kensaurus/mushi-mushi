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
  LIBRARY_UPDATE_SOURCES,
  OPEN_REPORT_STATUSES,
  REAL_REPORT_OR_FILTER,
  fixingBugsQuery,
  openBugsAndUpdatesQuery,
  openBugsQuery,
  openCriticalByProject,
  tallyOpenBugs,
  withOpenBugCounts,
} from '../../supabase/functions/_shared/open-bugs.ts'

/** Real bugs, no library update, and a bug without a source stays in. */
const NO_UPDATES = `and(or(${REAL_REPORT_OR_FILTER}),or(source.is.null,source.not.in.(${LIBRARY_UPDATE_SOURCES.join(',')})))`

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
      ['or', NO_UPDATES],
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
    expect(calls).toContainEqual(['or', NO_UPDATES])
  })

  it('a place that shows the library updates beside the bugs reads both, by the same rule', () => {
    const both = recordingDb()
    openBugsAndUpdatesQuery(both.db, ['p1'], { count: true })
    const bugs = recordingDb()
    openBugsQuery(bugs.db, ['p1'], { count: true })
    expect(both.calls.slice(0, -1)).toEqual(bugs.calls.slice(0, -1))
    expect(both.calls.at(-1)).toEqual(['or', REAL_REPORT_OR_FILTER])
  })

  it('fixingBugsQuery counts the same rows with a fix under way (Home "13 being fixed" beside the tab\'s 5, 2026-12-25)', () => {
    const open = recordingDb()
    openBugsAndUpdatesQuery(open.db, ['p1'], { count: true })
    const fixing = recordingDb()
    fixingBugsQuery(fixing.db, ['p1'])
    const but = (calls: Array<[string, ...unknown[]]>) => calls.filter(([m, col]) => !(m === 'in' && col === 'status'))
    expect(but(fixing.calls)).toEqual(but(open.calls))
    expect(fixing.calls).toContainEqual(['in', 'status', ['fixing']])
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

  // Which places count them, and that none counts by itself: open-bugs-everywhere.test.ts.
  it("Pipeline's waiting bugs use the same rule (live walk 2026-12-01)", () => {
    expect(read('pipeline.ts')).toMatch(/\.or\(REAL_REPORT_OR_FILTER\)/)
    // Reports behind fix attempts are titles only, never counted as waiting.
    expect(read('pipeline.ts')).toMatch(/titleReports: fixReports/)
  })

  it('Releases counts "Live, all time" as the Bugs Live chip does', () => {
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

describe('Overview counts THE open bugs (F26, owner walk 2026-12-09: 205 beside the Bugs page\'s 132)', () => {
  // Each query records its filters; awaiting it answers the count for (project, critical or not).
  function countingDb(counts: Record<string, { open: number; critical: number } | 'fail'>) {
    const seen: Array<Array<[string, ...unknown[]]>> = []
    const db = {
      from: () => ({
        select: () => {
          const calls: Array<[string, ...unknown[]]> = []
          seen.push(calls)
          const chain: Record<string, unknown> = {}
          for (const m of ['in', 'eq', 'or', 'is']) {
            chain[m] = (...a: unknown[]) => {
              calls.push([m, ...a])
              return chain
            }
          }
          chain.then = (resolve: (v: unknown) => void) => {
            const pid = (calls.find(([m, col]) => m === 'in' && col === 'project_id')?.[2] as string[])[0]!
            const c = counts[pid]!
            if (c === 'fail') return resolve({ count: null, error: { message: 'boom' } })
            const critical = calls.some(([m, col, v]) => m === 'eq' && col === 'severity' && v === 'critical')
            resolve({ count: critical ? c.critical : c.open, error: null })
          }
          return chain
        },
      }),
    }
    return { db, seen }
  }

  it('replaces each card\'s open and critical counts with the open-bug counts', async () => {
    const { db, seen } = countingDb({ yen: { open: 27, critical: 2 }, glot: { open: 105, critical: 0 } })
    const cards = [
      { project_id: 'yen', name: 'yen-yen', open_reports: 46, critical_reports: 5 },
      { project_id: 'glot', name: 'glot.it', open_reports: 159, critical_reports: 1 },
    ]
    const out = await withOpenBugCounts(db, cards)
    expect(out).toEqual([
      { project_id: 'yen', name: 'yen-yen', open_reports: 27, critical_reports: 2 },
      { project_id: 'glot', name: 'glot.it', open_reports: 105, critical_reports: 0 },
    ])
    // Every read is the shared definition: bugs only, open statuses, real reports.
    for (const calls of seen) {
      expect(calls).toContainEqual(['eq', 'lane', 'bug'])
      expect(calls).toContainEqual(['in', 'status', OPEN_REPORT_STATUSES])
      expect(calls).toContainEqual(['or', NO_UPDATES])
    }
  })

  it('keeps the summary\'s numbers for a card whose counts could not be read', async () => {
    const { db } = countingDb({ yen: 'fail' })
    const card = { project_id: 'yen', open_reports: 46, critical_reports: 5 }
    expect(await withOpenBugCounts(db, [card])).toEqual([card])
  })
})
