/**
 * FILE: packages/server/src/__tests__/held-ships-counts.test.ts
 * PURPOSE: Home's "shipped past a hold" gate (review r7 S5) reads the counts Fixes › Shipped past a
 *          hold shows, from the same loop (loadHeldShips `countsOnly`), without the reads only the
 *          rows need. A failed review read throws instead of counting nothing held (review r7 S1:
 *          "0 shipped past a hold" for a list nobody could read was a false status).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

type Mod = typeof import('../../supabase/functions/_shared/hold-decisions-db.ts')
let loadHeldShips: Mod['loadHeldShips']
let heldFindings: Mod['heldFindings']
let heldReadBucket: Mod['heldReadBucket']
let heldReadLeastMinutes: Mod['heldReadLeastMinutes']
let openCauseCheck: Mod['openCauseCheck']
beforeAll(async () => {
  // As held-fixes-routes.test.ts: the shared modules read Deno.env.
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }
  ;({ loadHeldShips, heldFindings, heldReadBucket, heldReadLeastMinutes, openCauseCheck } = await import('../../supabase/functions/_shared/hold-decisions-db.ts'))
})

const P = '3000000e-0000-4000-8000-000000000000'
const HIGH = '6000000e-0000-4000-8000-000000000001'
const LOW = '6000000e-0000-4000-8000-000000000002'
const MERGED = '6000000e-0000-4000-8000-000000000003'
const OWN = '6000000e-0000-4000-8000-000000000004'
const R1 = '4000000e-0000-4000-8000-000000000001'
const NOW = new Date('2026-12-11T00:00:00Z')
const shipped = new Date(NOW.getTime() - 3 * 86_400_000).toISOString()
const attempt = (id: string, over: Record<string, unknown> = {}) => ({
  id, project_id: P, report_id: R1, pr_number: 1414, pr_url: 'https://github.com/acme/app/pull/1414', merged_via_pr_number: 1418,
  merged_via_pr_url: 'https://github.com/acme/app/pull/1418', shipped_at: shipped, commit_sha: `head-${id.slice(-1)}`, files_changed: ['src/components/Button.tsx'], regressed_at: null, ...over,
})
const review = (fix_attempt_id: string, verdict: string) => ({ id: `rv-${fix_attempt_id}`, fix_attempt_id, project_id: P, status: 'completed', verdict, summary: 'x', completed_at: shipped })

function seed() {
  return {
    fix_attempts: [
      attempt(LOW),
      attempt(HIGH, { files_changed: ['src/lib/auth/session.ts', 'src/a.ts'] }),
      attempt(MERGED),
      // Merged on its own (not inside a batch): not a held batch ship.
      attempt(OWN, { merged_via_pr_number: 1414 }),
    ],
    fix_reviews: [review(LOW, 'hold'), review(HIGH, 'fix_first'), review(MERGED, 'merge'), review(OWN, 'hold')],
    fix_hold_decisions: [],
    fix_regressions: [],
    reports: [{ id: R1, project_id: P, summary: 'Sign-in loops', description: null, reopened_at: null, regressed_at: null }],
  }
}

describe('loadHeldShips countsOnly (Home, review r7 S5)', () => {
  it('gives the page\'s counts, with no rows and without reading reports or regressions', async () => {
    const full = await loadHeldShips(makeFakeDb(seed()) as never, P, { now: NOW })
    const db = makeFakeDb(seed())
    const from = vi.spyOn(db, 'from')
    const counts = await loadHeldShips(db as never, P, { now: NOW, countsOnly: true })
    expect(counts.counts).toEqual(full.counts)
    expect(counts.counts).toEqual({ shipped: 2, unreviewed: 2, high: 1, highUnreviewed: 1, riskUnknown: 0, riskUnknownUnreviewed: 0, leadUnreviewed: 1, acknowledged: 0, highUnreadLeastMinutes: 30, agedOutUnread: 0, agedOutHigh: 0, agedOutLeastMinutes: 0, acceptedUnread: 0, acceptedSample: 0, reverted: 0 })
    expect(counts.rows).toEqual([])
    expect(full.rows).toHaveLength(2)
    const tables = from.mock.calls.map((c) => c[0])
    expect(tables).not.toContain('reports')
    expect(tables).not.toContain('fix_regressions')
  })

  // Console walk r8 (2026-12-11, #2a): PRs #1421 and #1415 stored no file list and counted as not high
  // risk, so the page said 16 high risk where 18 were. Unknown is never low: it counts with high, and apart.
  it('counts a held ship with no stored file list as high risk, and as risk unknown', async () => {
    const NOFILES = '6000000e-0000-4000-8000-000000000005'
    const NULLFILES = '6000000e-0000-4000-8000-000000000006'
    const s = seed()
    s.fix_attempts.push(attempt(NOFILES, { files_changed: [] }), attempt(NULLFILES, { files_changed: null }))
    s.fix_reviews.push(review(NOFILES, 'hold'), review(NULLFILES, 'fix_first'))
    const full = await loadHeldShips(makeFakeDb(s) as never, P, { now: NOW })
    expect(full.counts).toEqual({ shipped: 4, unreviewed: 4, high: 3, highUnreviewed: 3, riskUnknown: 2, riskUnknownUnreviewed: 2, leadUnreviewed: 3, acknowledged: 0, highUnreadLeastMinutes: 50, agedOutUnread: 0, agedOutHigh: 0, agedOutLeastMinutes: 0, acceptedUnread: 0, acceptedSample: 0, reverted: 0 })
    const unknown = full.rows.filter((r) => r.riskUnknown)
    expect(unknown.map((r) => r.attemptId).sort()).toEqual([NOFILES, NULLFILES].sort())
    for (const r of unknown) expect(r).toMatchObject({ high: true, areas: [], highFiles: [] })
    // High risk and unknown come before the low-risk fix.
    expect(full.rows.at(-1)!.attemptId).toBe(LOW)
  })

  // Review 2026-12-16 (one fact, one place): Home said "≥2½ h" (10 minutes × the count) while Sign-offs
  // said "at least 8½ hours" (each row's own time). Both now show this one sum.
  it('sums each unread high-risk fix\'s own least reading time, the same sum the rows give', async () => {
    const NOFILES = '6000000e-0000-4000-8000-000000000005'
    const LONG = '6000000e-0000-4000-8000-000000000007'
    const READ = '6000000e-0000-4000-8000-000000000008'
    const s = seed()
    ;(s.fix_attempts[1] as Record<string, unknown>).expectation = { version: 1, bucket: 'le30' }
    s.fix_attempts.push(
      attempt(NOFILES, { files_changed: [] }),
      attempt(LONG, { files_changed: ['supabase/migrations/1_x.sql'], expectation: { version: 1, bucket: 'gt30' } }),
      attempt(READ, { files_changed: ['src/lib/auth/a.ts'], expectation: { version: 1, bucket: 'gt30' } }),
    )
    s.fix_reviews.push(review(NOFILES, 'hold'), review(LONG, 'hold'), review(READ, 'hold'))
    ;(s.fix_hold_decisions as unknown[]).push({ fix_attempt_id: READ, project_id: P, outcome: 'fine', evidence: 'person_verified', read_via: 'console', head_sha: 'head-8', decided_at: shipped })
    const full = await loadHeldShips(makeFakeDb(s) as never, P, { now: NOW })
    const counts = await loadHeldShips(makeFakeDb(s) as never, P, { now: NOW, countsOnly: true })
    // le30 (30) + gt30 (30) + no file list (the 10-minute floor); the one a person read is not counted.
    expect(full.counts.highUnreadLeastMinutes).toBe(70)
    expect(counts.counts.highUnreadLeastMinutes).toBe(70)
    const fromRows = full.rows.filter((r) => r.high && r.person === null).reduce((n, r) => n + heldReadLeastMinutes(r.readBucket), 0)
    expect(fromRows).toBe(70)
    // Not the count times the floor, which is what Home used to say.
    expect(full.counts.highUnreviewed * 10).not.toBe(70)
  })

  it('a review read that fails throws: never "0 shipped past a hold" for a list it could not read', async () => {
    const db = makeFakeDb(seed(), { failRead: (t) => (t === 'fix_reviews' ? 'timeout' : null) })
    await expect(loadHeldShips(db as never, P, { now: NOW, countsOnly: true })).rejects.toThrow(/fix reviews read failed/)
    await expect(loadHeldShips(makeFakeDb(seed(), { failRead: (t) => (t === 'fix_reviews' ? 'timeout' : null) }) as never, P, { now: NOW })).rejects.toThrow(/fix reviews read failed/)
  })
})

// Owner's North Star UI spec (2026-12-14, §3.4, G9): the Sign-offs pane says why the review held a
// fix, what to look at in the diff, and how long it takes to read, from the list's own rows.
describe('loadHeldShips rows carry what the Sign-offs pane shows', () => {
  it('orders the review findings blocker first and drops malformed ones', () => {
    const out = heldFindings([
      { severity: 'minor', file: 'a.ts', line: 3, issue: 'small' },
      { severity: 'blocker', file: 'b.ts', line: null, issue: '  breaks\n sign-in ' },
      { severity: 'major', file: '', line: -1, issue: 'no file' },
      { severity: 'blocker', file: 'c.ts', issue: '' },
      'not an object',
      null,
    ])
    expect(out).toEqual([
      { severity: 'blocker', file: 'b.ts', line: null, issue: 'breaks sign-in' },
      { severity: 'major', file: null, line: null, issue: 'no file' },
      { severity: 'minor', file: 'a.ts', line: 3, issue: 'small' },
    ])
    expect(heldFindings(null)).toEqual([])
    expect(heldFindings(Array.from({ length: 12 }, (_, i) => ({ severity: 'major', file: `f${i}.ts`, line: 1, issue: 'x' })))).toHaveLength(6)
  })

  it('reads the time from the stored contract, else from the file list, else says it is unknown', () => {
    expect(heldReadBucket({ version: 1, bucket: 'gt30' }, ['src/a.ts'], 4)).toEqual({ bucket: 'gt30', basis: 'contract' })
    expect(heldReadBucket({ version: 1, bucket: 'soon' }, ['src/lib/auth/session.ts'], 40).basis).toBe('file_list')
    const fromList = heldReadBucket(null, ['src/lib/auth/session.ts'], 40)
    expect(fromList.basis).toBe('file_list')
    // A high-risk change never reads as "about 2 minutes" (ADR 0124).
    expect(fromList.bucket).not.toBe('le2')
    expect(heldReadBucket(null, [], null)).toEqual({ bucket: null, basis: null })
  })

  it('puts findings, the person-decides sentence and the read time on each row', async () => {
    const s = seed()
    ;(s.fix_attempts[1] as Record<string, unknown>).expectation = { version: 1, bucket: 'le30' }
    ;(s.fix_reviews[1] as Record<string, unknown>).findings = [
      { severity: 'minor', file: 'src/a.ts', line: 9, issue: 'naming' },
      { severity: 'major', file: 'src/lib/auth/session.ts', line: 12, issue: 'session cookie lifetime changed' },
    ]
    ;(s.fix_reviews[1] as Record<string, unknown>).needs_human_decision = 'Keep the old cookie lifetime?'
    ;(s.fix_reviews[1] as Record<string, unknown>).experience = { cause_shown: 'unknown', cause_proof_step: ' Read the sign-in log\nof that day. ' }
    const { rows } = await loadHeldShips(makeFakeDb(s) as never, P, { now: NOW })
    const high = rows.find((r) => r.attemptId === HIGH)!
    expect(high.findings.map((f) => f.issue)).toEqual(['session cookie lifetime changed', 'naming'])
    expect(high.needsHumanDecision).toBe('Keep the old cookie lifetime?')
    expect(high).toMatchObject({ readBucket: 'le30', readBasis: 'contract' })
    const low = rows.find((r) => r.attemptId === LOW)!
    expect(low.findings).toEqual([])
    expect(low.needsHumanDecision).toBeNull()
    expect([high.causeCheck, low.causeCheck]).toEqual(['Read the sign-in log of that day.', null])
    expect(openCauseCheck({ cause_shown: 'yes', cause_proof_step: 'x' })).toBeNull()
    expect(low.readBasis).toBe('file_list')
  })
})
