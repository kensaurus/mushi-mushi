/**
 * FILE: packages/server/src/__tests__/bug-guards-db.test.ts
 * PURPOSE: Bug guards (ADR 0129), the database side, on the in-memory fake:
 *          the registry write when a fix ships (flag bug_guard_registry), a
 *          merged pull request moving and retiring guards, the recurrence of a
 *          fixed bug (flag guard_recurrence_link) inside and outside the 72 h
 *          watch, the fingerprint link that never reopens, and the guard check
 *          the quality gate reads (flag fix_guard_gate). Fixtures are synthetic.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
// An operators' feature (operator-flags.ts): the app in these tests is an operator's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'
import {
  applyGuardMerge,
  guardCheckFor,
  guardSummary,
  linkFingerprint,
  loadLiveGuards,
  recordGuardsForShippedFix,
  recordRecentRecurrences,
  recordShippedGuards,
  retireGuard,
} from '../../supabase/functions/_shared/bug-guards-db.ts'
import { recordRecurrence } from '../../supabase/functions/_shared/bug-guards-recurrence.ts'

const P = 'proj-1'
const R = 'rep-1'
const A = 'att-1'

function seed(extra: Record<string, Row[]> = {}, ring: 0 | 1 = 0) {
  return makeFakeDb(
    {
      release_flags: [],
      project_settings: [{ project_id: P, release_ring: ring, guard_policy: 'warn' }],
      fix_merge_gates: [
        {
          fix_attempt_id: A,
          project_id: P,
          report_id: R,
          repo: 'acme/web',
          head_sha: 'bbbbbbb2',
          base_sha: 'aaaaaaa1',
          merged_at: '2026-12-01T00:00:00Z',
          merge_sha: 'ccccccc3',
          evaluated_at: '2026-12-01T00:00:00Z',
          gates: [{ id: 'fail_to_pass', status: 'pass', evidence: { verdict: 'fail_to_pass', tests: ['src/draft.test.ts'], reasonChecked: true } }],
        },
      ],
      bug_guards: [],
      fix_regressions: [],
      reports: [],
      pr_checks: [],
      ...extra,
    },
    { autoId: true, uniques: { bug_guards: ['project_id', 'repo', 'test_path', 'test_name', 'report_id'], fix_regressions: ['fix_attempt_id', 'signal'] } },
  )
}

beforeEach(() => resetRolloutCache())

describe('recordGuardsForShippedFix', () => {
  it('writes one guard per proven test, once, for an app in the ring', async () => {
    const db = seed()
    expect(await recordGuardsForShippedFix(db as never, { id: A, project_id: P, report_id: R })).toBe(1)
    await recordGuardsForShippedFix(db as never, { id: A, project_id: P, report_id: R })
    const rows = db.table('bug_guards')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ report_id: R, repo: 'acme/web', test_path: 'src/draft.test.ts', reason_checked: true, source: 'ci_verify', proof_head_sha: 'bbbbbbb2' })
  })

  it('writes nothing outside the ring, without a proof, or without a report', async () => {
    const off = seed({}, 1)
    expect(await recordGuardsForShippedFix(off as never, { id: A, project_id: P, report_id: R })).toBe(0)
    resetRolloutCache()
    const noProof = seed({ fix_merge_gates: [{ fix_attempt_id: A, project_id: P, repo: 'acme/web', head_sha: 'bbbbbbb2', gates: [{ id: 'fail_to_pass', status: 'fail', evidence: { verdict: 'no_test' } }] }] })
    expect(await recordGuardsForShippedFix(noProof as never, { id: A, project_id: P, report_id: R })).toBe(0)
    expect(await recordGuardsForShippedFix(seed() as never, { id: A, project_id: P, report_id: null })).toBe(0)
  })
})

describe('applyGuardMerge and retireGuard', () => {
  const guard = (id: string, path: string) => ({ id, project_id: P, report_id: R, repo: 'acme/web', test_path: path, test_name: '', state: 'active', reason_checked: true, source: 'ci_verify', proof_head_sha: 'bbbbbbb2', created_at: '2026-12-01T00:00:00Z' })

  it('a merged PR moves a renamed guard and retires a deleted one with the reason', async () => {
    const db = seed({
      bug_guards: [guard('g1', 'src/draft.test.ts'), guard('g2', 'e2e/pay.spec.ts')],
      pr_checks: [{
        project_id: P, repo: 'acme/web', pr_number: 12, head_sha: 'ddddddd4', created_at: '2026-12-02T00:00:00Z', override_reason: null,
        checks: [{ id: 'guards', status: 'pass', evidence: { renamed: [{ guardId: 'g1', from: 'src/draft.test.ts', to: 'tests/draft.test.ts' }], notes: [{ kind: 'deleted', guardId: 'g2', reportId: R, file: 'e2e/pay.spec.ts' }] } }],
      }],
    })
    expect(await applyGuardMerge(db as never, { projectId: P, repo: 'acme/web', prNumber: 12, headSha: 'ddddddd4' })).toEqual({ moved: 1, retired: 1, lax: 0 })
    const [g1, g2] = db.table('bug_guards')
    expect(g1).toMatchObject({ test_path: 'tests/draft.test.ts', state: 'active' })
    expect(g2).toMatchObject({ state: 'retired', retired_reason: 'deleted in #12', retired_by_pr: 12 })
    expect(await loadLiveGuards(db as never, P, 'Acme/Web')).toEqual([{ id: 'g1', reportId: R, testPath: 'tests/draft.test.ts', reportTitle: null }])
  })

  // ADR 0129, r13 (pipeline-rethink review 3): an override answers a false hold more often than not.
  it('an override of a held guard keeps it (marked lax_suspect); only a deletion retires', async () => {
    const db = seed({
      bug_guards: [guard('g1', 'src/draft.test.ts'), guard('g2', 'e2e/pay.spec.ts')],
      pr_checks: [{
        project_id: P, repo: 'acme/web', pr_number: 14, head_sha: 'eeeeeee5', created_at: '2026-12-02T00:00:00Z', override_reason: 'the helper was only renamed',
        checks: [{ id: 'guards', status: 'fail', hits: [
          { rule: 'bug-guard', kind: 'assertions_changed', guardId: 'g1', reportId: R, file: 'src/draft.test.ts', line: 0, text: '', message: '' },
          { rule: 'bug-guard', kind: 'deleted', guardId: 'g2', reportId: R, file: 'e2e/pay.spec.ts', line: 0, text: '', message: '' },
        ] }],
      }],
    })
    expect(await applyGuardMerge(db as never, { projectId: P, repo: 'acme/web', prNumber: 14, headSha: 'eeeeeee5' })).toEqual({ moved: 0, retired: 1, lax: 1 })
    const [g1, g2] = db.table('bug_guards')
    expect(g1).toMatchObject({ state: 'lax_suspect' })
    expect(g1!.retired_at).toBeFalsy()
    expect(g2).toMatchObject({ state: 'retired', retired_reason: 'deleted in #14: the helper was only renamed' })
    expect((await loadLiveGuards(db as never, P, 'acme/web')).map((g) => g.id)).toEqual(['g1'])
  })

  it('"Feature removed" needs a reason and retires once', async () => {
    const db = seed({ bug_guards: [guard('g1', 'src/draft.test.ts')] })
    await expect(retireGuard(db as never, { projectId: P, guardId: 'g1', reason: '  ' })).rejects.toThrow('reason')
    expect(await retireGuard(db as never, { projectId: P, guardId: 'g1', reason: 'Feature removed: old checkout' })).toBe(1)
    expect(await retireGuard(db as never, { projectId: P, guardId: 'g1', reason: 'again' })).toBe(0)
    expect(db.table('bug_guards')[0]).toMatchObject({ state: 'retired', retired_reason: 'Feature removed: old checkout' })
  })
})

describe('recordRecurrence', () => {
  const live = { id: 'g1', project_id: P, report_id: R, repo: 'acme/web', test_path: 'src/draft.test.ts', test_name: '', state: 'active', reason_checked: true, source: 'ci_verify', proof_head_sha: 'bbbbbbb2' }

  it('past the 72 h watch: guards turn lax_suspect and the fix gets one recurred_after_watch row', async () => {
    const db = seed({ bug_guards: [live] })
    const now = new Date('2026-12-07T00:00:00Z')
    expect(await recordRecurrence(db as never, { projectId: P, reportId: R, signal: 'sentry', now })).toEqual({ laxGuards: 1, regression: true })
    expect(db.table('bug_guards')[0]).toMatchObject({ state: 'lax_suspect' })
    const reg = db.table('fix_regressions')
    expect(reg).toHaveLength(1)
    expect(reg[0]).toMatchObject({ fix_attempt_id: A, signal: 'recurred_after_watch', merge_sha: 'ccccccc3', revert_state: 'off' })
    expect(String(reg[0]!.detail)).toContain('too lax')
  })

  it('inside the watch: guards still turn lax, but no new regression row (report_reopened covers it)', async () => {
    const db = seed({ bug_guards: [live] })
    const now = new Date('2026-12-02T00:00:00Z')
    expect(await recordRecurrence(db as never, { projectId: P, reportId: R, signal: 'cloudwatch', now })).toEqual({ laxGuards: 1, regression: false })
    expect(db.table('fix_regressions')).toHaveLength(0)
  })

  it('outside the ring it does nothing', async () => {
    const db = seed({ bug_guards: [live] }, 1)
    expect(await recordRecurrence(db as never, { projectId: P, reportId: R, signal: 'sentry' })).toEqual({ laxGuards: 0, regression: false })
    expect(db.table('bug_guards')[0]).toMatchObject({ state: 'active' })
  })
})

describe('linkFingerprint never reopens', () => {
  const consoleLogs = [{ level: 'error', message: 'TypeError: x', stack: 'TypeError: x\n    at saveDraft (https://a.b/src/draft.ts:1:2)\n    at onClose (https://a.b/src/sheet.tsx:3:4)' }]

  it('stores the fingerprint and links a fixed report with the same one, leaving it fixed', async () => {
    const db = seed({ reports: [{ id: 'new', project_id: P, status: 'new', created_at: '2026-12-07T00:00:00Z' }] })
    const first = await linkFingerprint(db as never, { projectId: P, reportId: 'new', consoleLogs })
    expect(first.fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(first.possibleOf).toBeNull()
    db.table('reports').push({ id: 'old', project_id: P, status: 'fixed', error_fingerprint: first.fingerprint, created_at: '2026-11-01T00:00:00Z' })
    db.table('reports').push({ id: 'newer', project_id: P, status: 'new', created_at: '2026-12-07T01:00:00Z' })
    const second = await linkFingerprint(db as never, { projectId: P, reportId: 'newer', consoleLogs })
    expect(second.possibleOf).toBe('old')
    const rows = db.table('reports')
    expect(rows.find((r) => r.id === 'newer')).toMatchObject({ regression_of_report_id: 'old', error_fingerprint: first.fingerprint })
    expect(rows.find((r) => r.id === 'old')).toMatchObject({ status: 'fixed' })
  })

  it('a report with no stacked error stores nothing', async () => {
    const db = seed({ reports: [{ id: 'new', project_id: P, status: 'new' }] })
    expect(await linkFingerprint(db as never, { projectId: P, reportId: 'new', consoleLogs: [{ level: 'error', message: 'oops' }] })).toEqual({ fingerprint: null, possibleOf: null })
  })
})

describe('guardCheckFor and guardSummary', () => {
  it('reads the head proof under the app policy (warn = advisory); off = no check', async () => {
    const db = seed()
    expect(await guardCheckFor(db as never, { id: A, project_id: P }, 'bbbbbbb2')).toMatchObject({ id: 'guard', status: 'pass', advisory: true })
    resetRolloutCache()
    const off = seed({ project_settings: [{ project_id: P, release_ring: 0, guard_policy: 'off' }] })
    expect(await guardCheckFor(off as never, { id: A, project_id: P }, 'bbbbbbb2')).toBeNull()
  })

  it('counts shipped fixes and their guards', async () => {
    const db = seed({
      fix_attempts: [
        { id: A, project_id: P, report_id: R, shipped_at: '2026-12-01T00:00:00Z' },
        { id: 'att-2', project_id: P, report_id: 'rep-2', shipped_at: '2026-12-02T00:00:00Z' },
      ],
      bug_guards: [{ id: 'g1', project_id: P, report_id: R, repo: 'acme/web', test_path: 'a.test.ts', state: 'active', reason_checked: true, source: 'ci_verify', proof_head_sha: 'bbbbbbb2', created_at: '2026-12-01T00:00:00Z' }],
    })
    const s = await guardSummary(db as never, P, 90, new Date('2026-12-07T00:00:00Z'))
    expect(s.coverage).toMatchObject({ shipped: 2, guarded: 1, byAssertion: 1, unguarded: 1 })
  })
})

describe("fix-verifier's sweeps (every merge path, no api code)", () => {
  it('recordShippedGuards: a fix shipped today with no guard gets its guards, once', async () => {
    const db = seed({ fix_attempts: [{ id: A, project_id: P, report_id: R, shipped_at: '2026-12-06T23:00:00Z' }, { id: 'old', project_id: P, report_id: 'rep-old', shipped_at: '2026-11-01T00:00:00Z' }] })
    const now = new Date('2026-12-07T01:00:00Z')
    expect(await recordShippedGuards(db as never, now)).toEqual({ checked: 1, recorded: 1 })
    expect(await recordShippedGuards(db as never, now)).toEqual({ checked: 0, recorded: 0 })
    expect(db.table('bug_guards')).toHaveLength(1)
  })

  it('recordRecentRecurrences: a Sentry reopen marks the guard lax; a widget report is never read', async () => {
    const live = { id: 'g1', project_id: P, report_id: R, repo: 'acme/web', test_path: 'src/draft.test.ts', test_name: '', state: 'active', reason_checked: true, source: 'ci_verify', proof_head_sha: 'bbbbbbb2' }
    const db = seed({
      bug_guards: [live, { ...live, id: 'g2', report_id: 'rep-w' }],
      reports: [
        { id: R, project_id: P, source: 'sentry', status: 'reopened', regressed_at: '2026-12-06T22:00:00Z' },
        { id: 'rep-w', project_id: P, source: 'widget', status: 'reopened', regressed_at: '2026-12-06T22:00:00Z' },
      ],
    })
    const res = await recordRecentRecurrences(db as never, new Date('2026-12-07T00:00:00Z'))
    expect(res).toEqual({ reports: 1, lax: 1, regressions: 1 })
    expect(db.table('bug_guards').map((g) => g.state)).toEqual(['lax_suspect', 'active'])
    expect(db.table('fix_regressions')[0]).toMatchObject({ signal: 'recurred_after_watch', evidence: expect.objectContaining({ signal: 'sentry' }) })
  })
})
