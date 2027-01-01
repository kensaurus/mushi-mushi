/**
 * FILE: diagnosis-limit.test.ts
 * PURPOSE: A report over the plan limit says so, is not tried again and again,
 *          and is diagnosed by itself once its team has room, never over the limit.
 *
 * REGRESSION (found 2027-01-01): classify-report wrote a status the database
 * refuses and never read the error, so the report looked like any other
 * undiagnosed one: recovery repeated the paid first check, and nothing started
 * the diagnosis after an upgrade or a new month.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Team {
  apps: string[]
  limit: number
  used: number
  overage?: number
  cap?: number | null
  paid?: boolean
  broken?: boolean
}
const world = vi.hoisted(() => ({ teams: [] as Team[], ownKey: new Set<string>() }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  projectHasOwnLlmKey: async (_db: unknown, id: string) => world.ownKey.has(id),
}))
vi.mock('../../supabase/functions/_shared/quota.ts', async (original) => ({
  ...(await original<typeof import('../../supabase/functions/_shared/quota.ts')>()),
  readDiagnosisQuota: async (_db: unknown, projectId: string) => {
    const t = world.teams.find((x) => x.apps.includes(projectId))!
    if (t.broken) return { unavailable: { allowed: false, reason: 'QUOTA_CHECK_UNAVAILABLE' } }
    return {
      projectIds: t.apps,
      periodStart: '2026-12-01T00:00:00.000Z',
      input: {
        plan: { id: 'p', display_name: 'P', included_diagnoses_per_month: t.limit, overage_unit_amount_decimal_diagnoses: t.overage ?? null },
        used: t.used,
        hasSubscription: t.paid ?? false,
        spendCapUsd: t.cap ?? null,
        periodResetsAt: '2027-02-01T00:00:00Z',
      },
    }
  },
}))

import { bugStateReportInput, deriveBugState } from '../../supabase/functions/_shared/bug-state.ts'
import { isHeldByLimit, LIMIT_HELD_ATTEMPTS, limitLine, limitMarker } from '../../supabase/functions/_shared/diagnosis-limit.ts'
import { diagnosisLimitReached, releaseHeldReport, releaseHeldReports } from '../../supabase/functions/_shared/diagnosis-limit-release.ts'
import { PARKED_ATTEMPTS } from '../../supabase/functions/_shared/restricted-reports.ts'
import { plainTriageError } from '../../supabase/functions/_shared/triage-queue-text.ts'

type Row = Record<string, unknown>

/** The few PostgREST filters the release uses, over rows in memory. */
function fakeDb(reports: Row[]) {
  const from = (table: string) => {
    let rows = table === 'reports' ? reports : []
    let patch: Row | null = null
    const keep = (test: (r: Row) => boolean) => { rows = rows.filter(test); return q }
    const done = () => {
      if (patch) for (const r of rows) Object.assign(r, patch)
      return { data: rows.map((r) => ({ ...r })), error: null }
    }
    const q = {
      select: () => q,
      update: (p: Row) => { patch = p; return q },
      eq: (c: string, v: unknown) => keep((r) => r[c] === v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
      is: (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v),
      gte: (c: string, v: string) => keep((r) => Date.parse(String(r[c])) >= Date.parse(v)),
      gt: (c: string, v: string) => keep((r) => String(r[c]) > v),
      // Stable sorts applied last key first would need the whole list; the callers' keys are independent here.
      order: (c: string) => { rows = [...rows].sort((a, b) => (c === 'created_at' && lastOrder === 'project_id' && a.project_id !== b.project_id ? 0 : String(a[c]).localeCompare(String(b[c])))); lastOrder = c; return q },
      limit: (n: number) => { rows = rows.slice(0, n); return q },
      maybeSingle: async () => ({ data: done().data[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve(done()).then(ok),
    }
    let lastOrder = ''
    return q
  }
  return { from } as unknown as Parameters<typeof releaseHeldReports>[0]
}

let n = 0
const waiting = (app: string, day: number, over: Row = {}): Row => ({
  id: `r${++n}`,
  project_id: app,
  status: 'new',
  created_at: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z`,
  processing_attempts: LIMIT_HELD_ATTEMPTS,
  processing_error: limitMarker('NO_SUBSCRIPTION_OVER_FREE'),
  stage1_classification: { category: 'bug' },
  extracted_symptoms: { evidence: { errors: 1 } },
  stage2_analysis: null,
  restricted_at: null,
  ...over,
})
const accepted = () => vi.fn(async (_row: { id: string }) => ({ status: 202 }))
const ids = (start: ReturnType<typeof accepted>) => start.mock.calls.map(([row]) => row.id)

beforeEach(() => {
  n = 0
  world.teams = []
  world.ownKey.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a report over the plan limit', () => {
  it('waits where neither pipeline recovery, a stuck count nor the daily put-back touches it', () => {
    expect(LIMIT_HELD_ATTEMPTS).toBeGreaterThan(PARKED_ATTEMPTS)
    const classify = readFileSync(fileURLToPath(new URL('../../supabase/functions/classify-report/index.ts', import.meta.url)), 'utf8')
    const deny = classify.slice(classify.indexOf("log.warn('Diagnosis quota gate"), classify.indexOf('{ status: 402'))
    expect(deny).toContain('processing_attempts: LIMIT_HELD_ATTEMPTS')
    expect(deny).toContain('if (holdErr) throw')
    expect(deny).not.toContain('status:')
  })

  it('says why in the console, not "sorted" or "failed"', () => {
    const row = waiting('a', 1)
    const state = deriveBugState({ report: bugStateReportInput(row) } as never)
    expect(state).toMatchObject({ state: 'new', label: 'Limit reached', fix_offered: false })
    expect(state.line).toContain('by itself after an upgrade')
    expect(limitLine(limitMarker('SPEND_CAP_REACHED'))).toContain('spend cap')
    expect(plainTriageError(String(row.processing_error))).toBe(limitLine(String(row.processing_error)))
    expect(isHeldByLimit({ ...row, status: 'dismissed' })).toBe(false)
  })
})

describe('releaseHeldReports', () => {
  it('starts nothing while the limit is still reached', async () => {
    world.teams = [{ apps: ['a'], limit: 300, used: 300 }]
    const rows = [waiting('a', 1)]
    const start = accepted()
    expect(await releaseHeldReports(fakeDb(rows), start)).toBe(0)
    expect(start).not.toHaveBeenCalled()
    expect(rows[0]).toMatchObject({ processing_attempts: LIMIT_HELD_ATTEMPTS })
  })

  it('after the reset starts the oldest first and stops at the limit, counted for the whole team', async () => {
    world.teams = [{ apps: ['a', 'b'], limit: 300, used: 298 }]
    const rows = [waiting('a', 9), waiting('b', 3), waiting('a', 5), waiting('b', 7)]
    const start = accepted()
    expect(await releaseHeldReports(fakeDb(rows), start)).toBe(2)
    expect(ids(start)).toEqual(['r2', 'r3'])
    // Three attempts: the five-minute recovery lane (< 3) must not start the same diagnosis again.
    expect(rows[1]).toMatchObject({ processing_attempts: 3, processing_error: null })
    expect(rows[3]).toMatchObject({ processing_attempts: LIMIT_HELD_ATTEMPTS })
  })

  const byCap = { processing_error: limitMarker('SPEND_CAP_REACHED') }

  it('after a raised cap starts what the cap stopped, up to the new cap', async () => {
    world.teams = [{ apps: ['a'], limit: 10, used: 10, overage: 0.5, cap: 1, paid: true }]
    const start = accepted()
    expect(await releaseHeldReports(fakeDb([1, 2, 3, 4].map((d) => waiting('a', d, byCap))), start)).toBe(2)
    expect(ids(start)).toEqual(['r1', 'r2'])
  })

  it('never charges for a backlog by itself: above the included diagnoses the other reports wait', async () => {
    world.teams = [{ apps: ['a'], limit: 10, used: 10, overage: 0.5, cap: 50, paid: true }]
    const rows = [waiting('a', 1), waiting('a', 2, { processing_error: limitMarker('OVER_INCLUDED_NO_OVERAGE') }), waiting('a', 3, byCap)]
    const start = accepted()
    expect(await releaseHeldReports(fakeDb(rows), start)).toBe(1)
    expect(ids(start)).toEqual(['r3'])
    expect(rows[0]).toMatchObject({ processing_attempts: LIMIT_HELD_ATTEMPTS })
  })

  it('after an upgrade starts the backlog as far as the included diagnoses reach, and no further', async () => {
    world.teams = [{ apps: ['a'], limit: 10, used: 8, overage: 0.5, cap: 50, paid: true }]
    const start = accepted()
    expect(await releaseHeldReports(fakeDb([1, 2, 3, 4].map((d) => waiting('a', d))), start)).toBe(2)
    expect(ids(start)).toEqual(['r1', 'r2'])
  })

  it('a new period is no raised cap: what the cap stopped before it also waits for the included diagnoses', async () => {
    world.teams = [{ apps: ['a'], limit: 10, used: 9, overage: 0.5, cap: 50, paid: true }]
    const before = { ...byCap, created_at: '2026-11-20T00:00:00+00:00' }
    const rows = [waiting('a', 1, before), waiting('a', 2, before)]
    const start = accepted()
    expect(await releaseHeldReports(fakeDb(rows), start)).toBe(1)
    world.teams[0]!.used = 10
    expect(await releaseHeldReports(fakeDb(rows), start)).toBe(0)
  })

  it('takes a limited batch per run, and a team with no room does not hold up another', async () => {
    world.teams = [{ apps: ['a'], limit: 1, used: 1 }, { apps: ['b'], limit: 1000, used: 0, paid: true }, { apps: ['c'], limit: 1, used: 0, broken: true }]
    const rows = [...Array.from({ length: 30 }, () => waiting('a', 1)), ...Array.from({ length: 30 }, () => waiting('b', 2)), waiting('c', 1)]
    const start = accepted()
    expect(await releaseHeldReports(fakeDb(rows), start)).toBe(20)
    expect(rows.filter((r) => r.processing_attempts === 3).every((r) => r.project_id === 'b')).toBe(true)
  })

  it('on Free, an app with its own AI key goes on; its sister app waits', async () => {
    world.teams = [{ apps: ['a', 'b'], limit: 300, used: 300 }]
    world.ownKey.add('b')
    const start = accepted()
    expect(await releaseHeldReports(fakeDb([waiting('a', 1), waiting('b', 2)]), start)).toBe(1)
    expect(ids(start)).toEqual(['r2'])
    expect(await diagnosisLimitReached(fakeDb([]), 'a')).toBe(true)
    expect(await diagnosisLimitReached(fakeDb([]), 'b')).toBe(false)
  })

  it('leaves restricted, closed and diagnosed reports alone', async () => {
    world.teams = [{ apps: ['a'], limit: 300, used: 0 }]
    const start = accepted()
    const rows = [waiting('a', 1, { restricted_at: '2026-12-02' }), waiting('a', 2, { status: 'dismissed' }), waiting('a', 3, { stage2_analysis: {} })]
    expect(await releaseHeldReports(fakeDb(rows), start)).toBe(0)
  })

  it('stops after a minute, so the usage alerts behind it still run', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] })
    world.teams = [{ apps: ['a'], limit: 300, used: 0 }]
    const slow = vi.fn(async () => {
      vi.setSystemTime(Date.now() + 25_000)
      return { status: 202 }
    })
    expect(await releaseHeldReports(fakeDb([1, 2, 3, 4, 5, 6].map((d) => waiting('a', d))), slow)).toBe(3)
  })

  it('calls the diagnosis as the first check does: the stored first result, and never the raw report', async () => {
    world.teams = [{ apps: ['a'], limit: 300, used: 0 }]
    const env: Record<string, string> = { SUPABASE_URL: 'https://x.test', SUPABASE_SERVICE_ROLE_KEY: 'k' }
    vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } })
    const sent = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 202 }))
    vi.stubGlobal('fetch', sent)
    expect(await releaseHeldReports(fakeDb([waiting('a', 1)]))).toBe(1)
    const request = new Request(...sent.mock.calls[0]!)
    expect(request.url).toBe('https://x.test/functions/v1/classify-report')
    expect(request.headers.get('authorization')).toBe('Bearer k')
    expect(await request.json()).toEqual({ reportId: 'r1', projectId: 'a', stage1Extraction: { category: 'bug' }, evidence: { errors: 1 }, airGap: true })
  })

  it('puts a report back when the start failed', async () => {
    world.teams = [{ apps: ['a'], limit: 300, used: 0 }]
    for (const start of [vi.fn(async () => ({ status: 500 })), vi.fn(async () => { throw new Error('network') })]) {
      const rows = [waiting('a', 1)]
      expect(await releaseHeldReports(fakeDb(rows), start)).toBe(0)
      expect(rows[0]).toMatchObject({ processing_attempts: LIMIT_HELD_ATTEMPTS, processing_error: 'quota_exceeded:NO_SUBSCRIPTION_OVER_FREE' })
    }
  })
})

describe('Retry on one report', () => {
  it('starts it once, also on a double click', async () => {
    const rows = [waiting('a', 1)]
    const start = accepted()
    const db = fakeDb(rows)
    expect(await releaseHeldReport(db, 'r1', start)).toBe('started')
    expect(await releaseHeldReport(db, 'r1', start)).toBe('taken')
    expect(start).toHaveBeenCalledTimes(1)
  })
})
