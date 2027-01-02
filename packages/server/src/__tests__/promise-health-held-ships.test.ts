/**
 * FILE: packages/server/src/__tests__/promise-health-held-ships.test.ts
 * PURPOSE: N6 "Held fixes shipped without a person's decision" (review r3) read from the database
 *          the way promise-health-db.ts reads it: fixes shipped in the last 30 days; inside a batch
 *          when merged_via_pr_number is set and is not the fix's own pr_number; held when the newest
 *          finished AI review (by completed_at) said hold or "fix first"; unseen unless a person's
 *          hold decision (fix_hold_decisions, D22) said fine from a console session on the shipped
 *          head before it shipped. Also: the breakdown grades carry their report's source.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const P = '2000000c-0000-4000-8000-000000000000'
const OTHER = '2000000c-0000-4000-8000-0000000000ff'
const day = 86_400_000
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toISOString()

let health: typeof import('../../supabase/functions/_shared/promise-health.ts')
let healthDb: typeof import('../../supabase/functions/_shared/promise-health-db.ts')
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: () => undefined } })
  health = await import('../../supabase/functions/_shared/promise-health.ts')
  healthDb = await import('../../supabase/functions/_shared/promise-health-db.ts')
})

const attempt = (id: string, over: Record<string, unknown>) => ({ id, project_id: P, pr_number: 10, merged_via_pr_number: 99, shipped_at: at(2), commit_sha: `h-${id}`, ...over })
const review = (fixId: string, verdict: string | null, completedDaysAgo: number, status = 'completed') => ({
  id: `rv-${fixId}-${completedDaysAgo}-${verdict}`, fix_attempt_id: fixId, verdict, status, completed_at: at(completedDaysAgo),
})

function db() {
  return makeFakeDb({
    fix_attempts: [
      attempt('a-held', {}), // batch, held, nobody: counts
      attempt('a-first', { pr_number: null }), // a null pr_number is another PR: batch, fix_first: counts
      attempt('a-person', {}), // a person said fine on its head before it shipped: not counted
      attempt('a-late', {}), // a person read it only after it shipped: still counted
      attempt('a-github', {}), // a person's fix_decisions row (a GitHub login) is no hold decision: counted
      attempt('a-own', { merged_via_pr_number: 10 }), // shipped through its own PR: not a batch
      attempt('a-direct', { merged_via_pr_number: null }), // its own merge
      attempt('a-later-ok', {}), // held, then a newer review approved it
      attempt('a-old', { shipped_at: at(40) }), // outside the 30 days
      attempt('a-other-app', { project_id: OTHER }),
    ],
    fix_reviews: [
      review('a-held', 'hold', 3),
      review('a-first', 'fix_first', 3),
      review('a-person', 'hold', 3),
      review('a-late', 'fix_first', 3),
      review('a-github', 'hold', 3),
      review('a-own', 'hold', 3),
      review('a-later-ok', 'hold', 5),
      review('a-later-ok', 'approve', 3),
      review('a-held', 'approve', 1, 'running'), // not finished: ignored
      review('a-other-app', 'hold', 3),
    ],
    fix_hold_decisions: [
      { fix_attempt_id: 'a-person', project_id: P, outcome: 'fine', evidence: 'person_verified', head_sha: 'h-a-person', decided_at: at(3), decided_by: 'u1' },
      { fix_attempt_id: 'a-late', project_id: P, outcome: 'fine', evidence: 'person_verified', head_sha: 'h-a-late', decided_at: at(1), decided_by: 'u1' },
    ],
    fix_decisions: [
      { id: 'd1', fix_attempt_id: 'a-github', project_id: P, decided_by_kind: 'person', actor_evidence: 'github_login', decision: 'merged', decided_at: at(2) },
      { id: 'd2', fix_attempt_id: 'a-held', project_id: P, decided_by_kind: 'fold_agent', decision: 'folded', decided_at: at(2) },
    ],
    classification_evaluations: [
      { id: 'e1', project_id: P, report_id: 'r1', created_at: at(1), eb_agreed: true, classification_agreed: true },
      { id: 'e2', project_id: P, report_id: 'r2', created_at: at(1), eb_agreed: false, classification_agreed: true },
    ],
    reports: [
      { id: 'r1', project_id: P, eb_source: 'stage1', reporter_kind: 'end_user' },
      { id: 'r2', project_id: P, eb_source: 'stage2', reporter_kind: 'operator' },
    ],
  })
}

describe('promise health: held fixes shipped without a person (N6)', () => {
  it('reads every fix shipped in 30 days and counts the batch ships past a hold that no person decided', async () => {
    const inputs = await healthDb.loadPromiseHealthInputs(db() as never, P)
    expect(inputs.heldShips).toHaveLength(8)
    const unseen = inputs.heldShips!.filter((r) => health.shippedPastHoldUnseen(r)).map((r) => r.attemptId).sort()
    expect(unseen).toEqual(['a-first', 'a-github', 'a-held', 'a-late'])
    const h = health.buildPromiseHealth(inputs, new Date())
    const m = h.promises.flatMap((p) => p.metrics).find((x) => x.id === 'held_shipped_without_person')!
    expect(m).toMatchObject({ value: 4, of: 8, state: 'needs_you', detail: { in_batch: 6 } })
  })

  it("each breakdown grade carries its report's source and writer now (review r7: whose reports)", async () => {
    const inputs = await healthDb.loadPromiseHealthInputs(db() as never, P)
    expect(inputs.breakdownGrades).toEqual(expect.arrayContaining([
      { created_at: expect.any(String), agreed: true, source: 'stage1', reporter_kind: 'end_user', known_by: null },
      { created_at: expect.any(String), agreed: false, source: 'stage2', reporter_kind: 'operator', known_by: null },
    ]))
  })
})

describe('promise health: repairs of findings worked out from code (ADR 0143)', () => {
  it('leave every repair count, so a fixed audit finding is in no denominator', async () => {
    const d = db()
    const repair = (report_id: string) => ({ project_id: P, report_id, initiator: 'agent', path: 'agent_fix', visibility: null, repaired_at: at(1), shipped_at: at(1), live_at: at(1), told_fixed_at: null })
    d.table('report_repair').push(repair('r1'), repair('r-read-in-code'))
    d.table('reports').push({ id: 'r-read-in-code', project_id: P, known_by: 'inferred', reporter_kind: 'agent' })
    const inputs = await healthDb.loadPromiseHealthInputs(d as never, P)
    expect(inputs.repair?.map((r) => r.report_id)).toEqual(['r1'])
  })

  // Walk of 2026-12-27: Home said "1 live" over a list of 10, because 9 were found by reading the code.
  it('are counted beside the goal for Home, by where each one stands now', async () => {
    const d = db()
    const repair = (report_id: string, shipped_at = at(1)) => ({ project_id: P, report_id, initiator: 'agent', path: 'agent_fix', visibility: null, repaired_at: at(1), shipped_at, live_at: at(1), told_fixed_at: null })
    const read = (id: string, status: string) => ({ id, project_id: P, known_by: 'inferred', reporter_kind: 'agent', status })
    d.table('report_repair').push(repair('r1'), repair('c-live'), repair('c-live-2'), repair('c-confirmed'), repair('c-reopened'), repair('c-old', at(40)))
    d.table('reports').push(read('c-live', 'fixed'), read('c-live-2', 'fixed'), read('c-confirmed', 'verified'), read('c-reopened', 'reopened'), read('c-old', 'fixed'))
    const inputs = await healthDb.loadPromiseHealthInputs(d as never, P)
    expect(inputs.shippedFromCode).toEqual({ live: 2, confirmed: 1, quiet: 0 })
    const m = health.buildPromiseHealth(inputs, new Date()).promises.flatMap((p) => p.metrics).find((x) => x.id === 'confirmed_after_ship')!
    expect(m.detail).toMatchObject({ shipped: 1, from_code_live: 2, from_code_confirmed: 1 })
  })

  // Home said 82 where Fixes said 80 (2026-12-28): two were reopened after their fix, then closed again.
  it('are not live once they came back after the fix, by the rule every other fix has', async () => {
    const d = db()
    const repair = (report_id: string) => ({ project_id: P, report_id, initiator: 'agent', path: 'agent_fix', visibility: null, repaired_at: at(3), shipped_at: at(3), live_at: at(3), told_fixed_at: null })
    const read = (id: string, reopened_at: string | null) => ({ id, project_id: P, known_by: 'inferred', reporter_kind: 'agent', status: 'fixed', reopened_at })
    d.table('report_repair').push(repair('c-live'), repair('c-back'), repair('c-before'))
    d.table('reports').push(read('c-live', null), read('c-back', at(1)), read('c-before', at(9)))
    const inputs = await healthDb.loadPromiseHealthInputs(d as never, P)
    expect(inputs.shippedFromCode).toEqual({ live: 2, confirmed: 0, quiet: 0 })
  })

  it('still reach Home when no other fix shipped: a count, not a blank', async () => {
    const d = db()
    d.table('report_repair').push({ project_id: P, report_id: 'c-live', initiator: 'agent', path: 'agent_fix', visibility: null, repaired_at: at(1), shipped_at: at(1), live_at: at(1), told_fixed_at: null })
    d.table('reports').push({ id: 'c-live', project_id: P, known_by: 'inferred', reporter_kind: 'agent', status: 'fixed' })
    const inputs = await healthDb.loadPromiseHealthInputs(d as never, P)
    const m = health.buildPromiseHealth(inputs, new Date()).promises.flatMap((p) => p.metrics).find((x) => x.id === 'confirmed_after_ship')!
    expect(m.detail).toMatchObject({ shipped: 0, confirmed: 0, not_seen: 0, no_chance: 0, from_code_live: 1, from_code_confirmed: 0 })
  })
})
