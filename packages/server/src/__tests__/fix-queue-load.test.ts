/**
 * FILE: fix-queue-load.test.ts
 * PURPOSE: An undecided fix never ages out of the Fixes queue (lead, 2026-12-05). loadFixQueue
 *          read only fix attempts from the 30-day window, so a bug whose fix failed (or whose PR
 *          was still open) 60 days ago dropped out of "Needs you" with nobody having decided.
 *          Now an unmerged attempt from before the window whose bug is still open is read too;
 *          a decided one (merged, fixed, dismissed) keeps the 30-day limit.
 */
import { describe, expect, it } from 'vitest'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const { loadFixQueue } = await import('../../supabase/functions/_shared/fix-queue-load.ts')

type Row = Record<string, unknown>

const ORG = '0a000000-0000-4000-8000-000000000001'
const P = '10000000-0000-4000-8000-000000000001'
const OLD_OPEN = '20000000-0000-4000-8000-000000000001'
const OLD_MERGED = '20000000-0000-4000-8000-000000000002'
const OLD_DISMISSED = '20000000-0000-4000-8000-000000000003'
const NOW = new Date('2026-12-05T04:00:00.000Z')
const DAYS_AGO_60 = '2026-10-06T10:00:00.000Z'

function tables(): Record<string, Row[]> {
  const attempt = (id: string, report_id: string, extra: Row = {}) => ({
    id,
    report_id,
    project_id: P,
    status: 'failed',
    summary: null,
    rationale: null,
    files_changed: null,
    lines_changed: null,
    pr_url: null,
    pr_number: null,
    pr_state: null,
    merged_at: null,
    shipped_at: null,
    merged_via_pr_number: null,
    check_run_conclusion: null,
    ci_infra: null,
    failure_category: 'tests',
    error: 'tests failed on the fix branch',
    created_at: DAYS_AGO_60,
    started_at: DAYS_AGO_60,
    live_at: null,
    updated_at: DAYS_AGO_60,
    ...extra,
  })
  const report = (id: string, status: string) => ({
    id,
    project_id: P,
    status,
    summary: `Bug ${id.slice(-1)}`,
    description: null,
    severity: 'high',
    diagnosed: true,
    processing_error: null,
    sentry_issue_url: null,
    component: null,
    created_at: DAYS_AGO_60,
  })
  return {
    fix_attempts: [
      attempt('30000000-0000-4000-8000-000000000001', OLD_OPEN),
      attempt('30000000-0000-4000-8000-000000000002', OLD_MERGED, {
        status: 'completed',
        failure_category: null,
        error: null,
        pr_url: 'https://example.test/pr/12',
        pr_number: 12,
        pr_state: 'merged',
        merged_at: '2026-10-07T10:00:00.000Z',
      }),
      attempt('30000000-0000-4000-8000-000000000003', OLD_DISMISSED),
    ],
    reports: [report(OLD_OPEN, 'classified'), report(OLD_MERGED, 'fixed'), report(OLD_DISMISSED, 'dismissed')],
    projects: [{ id: P, organization_id: ORG }],
    organization_members: [],
    byok_keys: [],
    fix_reviews: [],
  }
}

/** A PostgREST stand-in that applies the filters the loaders use, embedded reports!inner included. */
function fakeDb(t: Record<string, Row[]>) {
  const builder = (table: string) => {
    let rows = [...(t[table] ?? [])]
    const embedReports = { on: false }
    const field = (r: Row, col: string) => (col.startsWith('reports.') ? (t.reports ?? []).find((x) => x.id === r.report_id)?.[col.slice(8)] : r[col])
    const b: Record<string, unknown> = {
      select: (cols: string) => {
        embedReports.on = /reports!inner/.test(cols)
        return b
      },
      in: (col: string, values: unknown[]) => ((rows = rows.filter((r) => values.includes(r[col]))), b),
      eq: (col: string, v: unknown) => ((rows = rows.filter((r) => r[col] === v)), b),
      neq: (col: string, v: unknown) => ((rows = rows.filter((r) => r[col] !== v)), b),
      gte: (col: string, v: string) => ((rows = rows.filter((r) => String(r[col]) >= v)), b),
      lt: (col: string, v: string) => ((rows = rows.filter((r) => String(r[col]) < v)), b),
      is: (col: string, v: null) => ((rows = rows.filter((r) => (r[col] ?? null) === v)), b),
      not: (col: string, op: string, v: unknown) => {
        if (op === 'is') rows = rows.filter((r) => (r[col] ?? null) !== v)
        if (op === 'in') {
          const list = String(v).replace(/^\(|\)$/g, '').split(',')
          rows = rows.filter((r) => !list.includes(String(field(r, col))))
        }
        return b
      },
      order: () => b,
      limit: () => b,
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => {
        // An inner embed drops rows whose report is missing, as PostgREST does.
        const data = embedReports.on ? rows.filter((r) => (t.reports ?? []).some((x) => x.id === r.report_id)) : rows
        return Promise.resolve({ data, error: null }).then(ok, fail)
      },
    }
    return b
  }
  return { from: builder } as never
}

describe('loadFixQueue: undecided fixes never age out', () => {
  it('a 60-day-old fix that failed on a still-open bug is in Needs you', async () => {
    const q = await loadFixQueue(fakeDb(tables()), P, { now: NOW })
    expect(q.needs_you.map((r) => r.report_id)).toEqual([OLD_OPEN])
    expect(q.counts.needs_you).toBe(1)
  })

  it('a 60-day-old merged fix, or a dismissed bug, is not in the queue at all', async () => {
    const q = await loadFixQueue(fakeDb(tables()), P, { now: NOW })
    const all = [...q.needs_you, ...q.working, ...q.done].map((r) => r.report_id)
    expect(all).not.toContain(OLD_MERGED)
    expect(all).not.toContain(OLD_DISMISSED)
  })

  it('the sidebar badge and Home count it too (counts only)', async () => {
    const q = await loadFixQueue(fakeDb(tables()), P, { now: NOW, countsOnly: true })
    expect(q.counts.needs_you).toBe(1)
  })
})

describe('loadFixQueue: one row per combined pull request (release flag needs_you_one_row_per_pr)', () => {
  const LEAD = '40000000-0000-4000-8000-000000000001'
  const M1 = '40000000-0000-4000-8000-000000000002'
  const M2 = '40000000-0000-4000-8000-000000000003'
  const RECENT = '2026-12-01T10:00:00.000Z'

  function combinedTables(ring: 0 | 1): Record<string, Row[]> {
    const t = tables()
    const base = t.fix_attempts[0]!
    const attempt = (n: number, report_id: string, combined_into: string | null) => ({
      ...base,
      id: `50000000-0000-4000-8000-00000000000${n}`,
      report_id,
      combined_into,
      created_at: RECENT,
      started_at: RECENT,
      updated_at: RECENT,
    })
    const leadAttempt = '50000000-0000-4000-8000-000000000001'
    const report = (id: string, source: string) => ({ ...t.reports[0]!, id, source, created_at: RECENT })
    return {
      ...t,
      fix_attempts: [attempt(1, LEAD, null), attempt(2, M1, leadAttempt), attempt(3, M2, leadAttempt)],
      reports: [report(LEAD, 'ux_scorecard'), report(M1, 'ux_scorecard'), report(M2, 'widget')],
      release_flags: [],
      project_settings: [{ project_id: P, release_ring: ring }],
    }
  }

  it('ring 0: the three reports of one PR are one row, and the badge counts it once', async () => {
    const q = await loadFixQueue(fakeDb(combinedTables(0)), P, { now: NOW })
    expect(q.needs_you).toHaveLength(1)
    expect(q.needs_you[0]!.combined?.line).toBe('3 fixes in this PR')
    expect(q.needs_you[0]!.from_person).toBe(true)
    const badge = await loadFixQueue(fakeDb(combinedTables(0)), P, { now: NOW, countsOnly: true })
    expect(badge.counts.needs_you).toBe(1)
  })

  it('ring 1: one row per report, as before', async () => {
    const q = await loadFixQueue(fakeDb(combinedTables(1)), P, { now: NOW })
    expect(q.counts.needs_you).toBe(3)
    expect(q.needs_you.filter((r) => r.from_person).map((r) => r.report_id)).toEqual([M2])
  })
})
