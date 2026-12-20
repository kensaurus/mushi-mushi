/**
 * FILE: packages/server/src/__tests__/fix-undone-one-rule.test.ts
 * PURPOSE: Review r7 S1, one state source per bug: whether a shipped fix still stands is
 *          fix-report-truth.ts isFixUndone. The three places that had their own rule call it now
 *          (scripts/check-operator-displays.mjs fails on a new one):
 *            - fix-verify.ts reportReopenedSince (the verifier's "reopened after the merge");
 *            - bug-guards-ship.ts mergedFixOf (a merged-fix marker older than a later reopen);
 *            - hold-decisions-db.ts loadHeldShips "came back" (Fixes › Shipped past a hold).
 *          Each agrees with isFixUndone on the same facts, including the two places the old rules
 *          differed: a reopen at the very time of the ship, and a report that reads reopened with
 *          no reopen time.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

type Mods = {
  truth: typeof import('../../supabase/functions/_shared/fix-report-truth.ts')
  verify: typeof import('../../supabase/functions/_shared/fix-verify.ts')
  ship: typeof import('../../supabase/functions/_shared/bug-guards-ship.ts')
  holds: typeof import('../../supabase/functions/_shared/hold-decisions-db.ts')
}
let m: Mods
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }
  m = {
    truth: await import('../../supabase/functions/_shared/fix-report-truth.ts'),
    verify: await import('../../supabase/functions/_shared/fix-verify.ts'),
    ship: await import('../../supabase/functions/_shared/bug-guards-ship.ts'),
    holds: await import('../../supabase/functions/_shared/hold-decisions-db.ts'),
  }
})

const SHIPPED = '2026-12-05T10:00:00.000Z'
const CASES: Array<{ name: string; report: { status?: string | null; reopened_at?: string | null } | null }> = [
  { name: 'reopened after the ship', report: { status: 'reopened', reopened_at: '2026-12-06T10:00:00.000Z' } },
  { name: 'reopened at the very time of the ship', report: { status: 'reopened', reopened_at: SHIPPED } },
  { name: 'reopened before the ship', report: { status: 'fixed', reopened_at: '2026-12-04T10:00:00.000Z' } },
  { name: 'reads reopened with no reopen time', report: { status: 'reopened', reopened_at: null } },
  { name: 'fixed, never reopened', report: { status: 'fixed', reopened_at: null } },
  { name: 'no report', report: null },
]

describe('fix-verify reportReopenedSince is isFixUndone', () => {
  it.each(CASES)('$name', ({ report }) => {
    expect(m.verify.reportReopenedSince(report, SHIPPED)).toBe(m.truth.isFixUndone({ id: 'a', report_id: 'r', merged_at: SHIPPED }, report))
  })
  it('a reopen at the very time of the merge counts as reopened (one rule)', () => {
    expect(m.verify.reportReopenedSince({ status: 'reopened', reopened_at: SHIPPED }, SHIPPED)).toBe(true)
  })
})

describe('bug-guards-ship mergedFixOf drops a marker the one rule calls undone', () => {
  const marker = { at: SHIPPED, prUrl: 'https://github.com/acme/app/pull/9', attemptId: 'a1', via: 'release' }
  it.each([
    ['a later reopen', '2026-12-06T10:00:00.000Z', true],
    ['a reopen at the ship time', SHIPPED, true],
    ['an earlier reopen', '2026-12-04T10:00:00.000Z', false],
  ] as const)('%s', (_name, at, dropped) => {
    expect(m.ship.mergedFixOf({ merged_fix: marker, regressed: { at } }) === null).toBe(dropped)
    expect(m.truth.isFixUndone({ id: 'a', report_id: 'r', merged_at: SHIPPED }, { reopened_at: at })).toBe(dropped)
  })
  it('no reopen: the marker stands', () => {
    expect(m.ship.mergedFixOf({ merged_fix: marker })).toEqual(marker)
  })
})

describe('Shipped past a hold "came back" is the one rule', () => {
  const P = '3000000e-0000-4000-8000-000000000000'
  const A = '6000000e-0000-4000-8000-000000000002'
  const R = '4000000e-0000-4000-8000-000000000001'
  const NOW = new Date('2026-12-08T00:00:00Z')
  const seed = (report: Record<string, unknown>, attempt: Record<string, unknown> = {}) => ({
    fix_attempts: [{ id: A, project_id: P, report_id: R, pr_number: 1, pr_url: 'https://github.com/acme/app/pull/1', merged_via_pr_number: 2, merged_via_pr_url: 'https://github.com/acme/app/pull/2', shipped_at: SHIPPED, commit_sha: 'h', files_changed: ['src/a.tsx'], regressed_at: null, ...attempt }],
    fix_reviews: [{ id: 'rv', fix_attempt_id: A, project_id: P, status: 'completed', verdict: 'hold', summary: 'x', completed_at: SHIPPED }],
    fix_hold_decisions: [],
    fix_regressions: [],
    reports: [{ id: R, project_id: P, summary: 'x', description: null, status: 'fixed', reopened_at: null, regressed_at: null, ...report }],
  })
  const cameBack = async (report: Record<string, unknown>, attempt: Record<string, unknown> = {}) =>
    (await m.holds.loadHeldShips(makeFakeDb(seed(report, attempt)) as never, P, { now: NOW })).rows[0]!.cameBack

  it('a report that reads reopened with no reopen time came back (the old rule missed it)', async () => {
    expect(await cameBack({ status: 'reopened' })).toBe(true)
  })
  it('a reopen at the ship time came back; an earlier one did not', async () => {
    expect(await cameBack({ status: 'reopened', reopened_at: SHIPPED })).toBe(true)
    expect(await cameBack({ status: 'fixed', reopened_at: '2026-12-04T10:00:00.000Z' })).toBe(false)
  })
  it('a report regression after the ship came back; the fix\'s own regression always does', async () => {
    expect(await cameBack({ regressed_at: '2026-12-06T10:00:00.000Z' })).toBe(true)
    expect(await cameBack({}, { regressed_at: '2026-12-06T10:00:00.000Z' })).toBe(true)
    expect(await cameBack({})).toBe(false)
  })
  it('says the bug came back only when the bug was seen again, not when CI failed on the merge (owner\'s review r5)', async () => {
    const row = async (signal: string | null, report: Record<string, unknown> = {}, attempt: Record<string, unknown> = {}) => {
      const db = { ...seed(report, attempt), fix_regressions: signal ? [{ id: 'g', fix_attempt_id: A, project_id: P, signal }] : [] }
      const r = (await m.holds.loadHeldShips(makeFakeDb(db) as never, P, { now: NOW })).rows[0]!
      return [r.cameBack, r.bugBack]
    }
    const at = '2026-12-06T10:00:00.000Z'
    expect(await row('ci_failed_on_merge', {}, { regressed_at: at })).toEqual([true, false])
    expect(await row('ci_failed_on_merge')).toEqual([true, false])
    expect(await row('report_reopened')).toEqual([true, true])
    expect(await row(null, { reopened_at: at })).toEqual([true, true])
    expect(await row('person_asked')).toEqual([false, false])
    expect(await row('new_report_in_changed_file')).toEqual([false, false])
  })
  it('reads the same signals the regression watch calls a regression', async () => {
    const { REGRESSION_SIGNALS, signalRegresses } = await import('../../supabase/functions/_shared/fix-verify.ts')
    expect([...m.holds.UNDONE_SIGNALS]).toEqual(REGRESSION_SIGNALS.filter(signalRegresses))
  })
})
