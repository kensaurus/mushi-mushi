/**
 * The open-PR cap leaves out PRs that wait only for a person to read them (open-fix-prs-db.ts; owner,
 * 2026-12-16: held PRs do not block). Everything else still counts, and so does anything Mushi
 * could not read: a failed read only ever starts fewer fixes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
// An operators' feature (operator-flags.ts): the app in these tests is an operator's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error']) l[k] = () => {}
  l.child = () => l
  return { log: l }
})

import { decideOpenPrCap } from '../../supabase/functions/_shared/autofix-brakes.ts'
import { readOpenFixPrs, waitsOnlyForRead } from '../../supabase/functions/_shared/open-fix-prs-db.ts'
import { openPrBrake } from '../../supabase/functions/_shared/spend-down-db.ts'
import { resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'

beforeEach(() => resetRolloutCache())

const P = '10000000-0000-4000-8000-000000000001'
const NOW = new Date('2026-12-16T16:30:00Z')
type Row = Record<string, unknown>

const attempt = (n: number, over: Row = {}): Row => ({
  id: `fa-${n}`,
  project_id: P,
  pr_url: `https://github.com/acme/app/pull/${n}`,
  pr_number: n,
  pr_state: 'open',
  merged_at: null,
  status: 'completed',
  commit_sha: `head-${n}`,
  check_run_conclusion: 'success',
  ...over,
})
const review = (n: number, verdict: string, over: Row = {}): Row => ({ id: `rv-${n}`, fix_attempt_id: `fa-${n}`, status: 'completed', verdict, risk: 'high', head_sha: `head-${n}`, created_at: '2026-12-16T10:00:00Z', ...over })
const gate = (n: number, over: Row = {}): Row => ({ id: `q-${n}`, fix_attempt_id: `fa-${n}`, verdict: 'needs_you', head_sha: `head-${n}`, approved_at: null, evaluated_at: '2026-12-16T10:05:00Z', ...over })

function db(seed: Record<string, Row[]>, failRead?: (t: string) => string | null) {
  return makeFakeDb(
    { project_settings: [{ project_id: P, autofix_max_open_prs: 5, release_ring: 0 }], release_flags: [{ name: 'held_prs_do_not_count', stage: 'ring0' }], fix_attempts: [], fix_reviews: [], fix_quality_checks: [], fix_hold_decisions: [], fix_change_requests: [], ...seed },
    { autoId: true, ...(failRead ? { failRead } : {}) },
  ) as never
}
const five = [1, 2, 3, 4, 5].map((n) => attempt(n))

describe("the owner's two cases (2026-12-16)", () => {
  it('5 open, 3 of them held: room for 3 more', async () => {
    const seed = { fix_attempts: five, fix_reviews: [review(1, 'hold'), review(2, 'hold'), review(3, 'hold'), review(4, 'fix_first'), review(5, 'merge')] }
    expect(await readOpenFixPrs(db(seed), P, NOW)).toEqual({ counted: 2, waitingForRead: 3 })
    expect(await openPrBrake(db(seed), P)).toEqual({ allowed: true })
    // Three more open PRs that nobody holds fill it again.
    const more = { ...seed, fix_attempts: [...five, attempt(6), attempt(7)] }
    expect(await openPrBrake(db(more), P)).toEqual({ allowed: true })
    const full = await openPrBrake(db({ ...seed, fix_attempts: [...five, attempt(6), attempt(7), attempt(8)] }), P)
    expect(full).toMatchObject({ allowed: false, brake: 'open_pr_cap' })
    expect(full.allowed === false && full.reason).toMatch(/^Skipped: 5 Mushi Mushi fixes are open and not finished\. 3 more wait only for you to read and do not count\. /)
  })

  it('5 open, none held: refused, in the words it always had', async () => {
    const r = await openPrBrake(db({ fix_attempts: five, fix_reviews: [1, 2, 3, 4, 5].map((n) => review(n, 'merge')) }), P)
    expect(r).toMatchObject({ allowed: false, brake: 'open_pr_cap' })
    expect(r.allowed === false && r.reason).toMatch(/^Skipped: 5 Mushi Mushi fixes are waiting for review; review those first\./)
  })
})

it('upkeep (ADR 0161) never takes a place of a fix; when nobody can tell, it counts', async () => {
  const seed = { fix_attempts: [attempt(1, { agent: 'upkeep' }), ...five.slice(1)], skill_runs: [{ id: 'fa-1', kind: 'upkeep' }] }
  expect(await readOpenFixPrs(db(seed), P, NOW)).toEqual({ counted: 4, waitingForRead: 0 })
  expect(await openPrBrake(db(seed), P)).toEqual({ allowed: true })
  expect(await readOpenFixPrs(db(seed, (t) => (t === 'skill_runs' ? 'timeout' : null)), P, NOW)).toEqual({ counted: 5, waitingForRead: 0 })
  expect(await readOpenFixPrs(db({ ...seed, skill_runs: [] }), P, NOW)).toEqual({ counted: 5, waitingForRead: 0 })
})

it('an app outside early access counts every open PR, as before', async () => {
  const seed = { fix_attempts: five, fix_reviews: five.map((_, i) => review(i + 1, 'hold')), project_settings: [{ project_id: P, autofix_max_open_prs: 5, release_ring: 1 }] }
  expect(await readOpenFixPrs(db(seed), P, NOW)).toEqual({ counted: 5, waitingForRead: 0 })
  expect(await openPrBrake(db(seed), P)).toMatchObject({ allowed: false, brake: 'open_pr_cap' })
})

describe('what waits only for a read', () => {
  const held = { head: 'h', ci: 'success', review: { status: 'completed', verdict: 'hold', head_sha: 'h' }, quality: null, decided: null, beingChanged: false, risk: 'high' } as const

  it('a hold on the current head, and a merge the quality gate wants a person for', () => {
    expect(waitsOnlyForRead(held)).toBe(true)
    const merge = { ...held, review: { ...held.review, verdict: 'merge' }, quality: { verdict: 'needs_you', head_sha: 'h', approved_at: null } }
    expect(waitsOnlyForRead(merge)).toBe(true)
    // Approved, judged on an older commit, or safe to ship: nobody needs to read it.
    expect(waitsOnlyForRead({ ...merge, quality: { ...merge.quality, approved_at: '2026-12-16T11:00:00Z' } })).toBe(false)
    expect(waitsOnlyForRead({ ...merge, quality: { ...merge.quality, head_sha: 'old' } })).toBe(false)
    expect(waitsOnlyForRead({ ...merge, quality: { ...merge.quality, verdict: 'ship' } })).toBe(false)
    expect(waitsOnlyForRead({ ...merge, quality: null })).toBe(false)
  })

  it.each([
    ['a low-risk hold goes back to the agent (owner, 2026-12-17)', { risk: 'low' as const }],
    ['CI red', { ci: 'failure' }],
    ['CI not finished', { ci: null }],
    ['no head recorded', { head: null }],
    ['an agent is changing it', { beingChanged: true }],
    ['a person already said it needs a fix', { decided: 'needs_fix' as const }],
    ['not reviewed yet', { review: null }],
    ['the review is running again', { review: { ...held.review, status: 'queued' } }],
    ['the hold is on an older commit', { review: { ...held.review, head_sha: 'old' } }],
    ['fix first: Mushi follows it up', { review: { ...held.review, verdict: 'fix_first' }, quality: { verdict: 'needs_you', head_sha: 'h', approved_at: null } }],
  ])('%s: it still counts', (_name, over) => {
    expect(waitsOnlyForRead({ ...held, ...over })).toBe(false)
  })
})

it('a held fix reads its risk from its files when they are known, and from the review otherwise', async () => {
  const seed = (expectation: unknown) => ({ fix_attempts: [attempt(1, { expectation })], fix_reviews: [review(1, 'hold', { risk: 'low' })] })
  expect(await readOpenFixPrs(db(seed({ version: 1, risk: 'high' })), P, NOW)).toEqual({ counted: 0, waitingForRead: 1 })
  expect(await readOpenFixPrs(db(seed(null)), P, NOW)).toEqual({ counted: 1, waitingForRead: 0 })
})

describe('readOpenFixPrs', () => {
  it('reads the newest review and gate row of each fix, and leaves out one an agent is changing', async () => {
    const seed = {
      fix_attempts: [attempt(1), attempt(2), attempt(3)],
      fix_reviews: [review(1, 'hold', { id: 'old', created_at: '2026-12-15T10:00:00Z' }), review(1, 'merge'), review(2, 'merge'), review(3, 'hold')],
      fix_quality_checks: [gate(2)],
      fix_change_requests: [{ id: 'a', fix_attempt_id: 'fa-3', status: 'running', created_at: '2026-12-16T16:20:00Z' }],
    }
    // 1 is a merge now, 2 waits on the quality gate, 3 is being changed.
    expect(await readOpenFixPrs(db(seed), P, NOW)).toEqual({ counted: 2, waitingForRead: 1 })
  })

  it('a combined PR is one PR, whichever of its attempts carries the review', async () => {
    const same = { pr_url: 'https://github.com/acme/app/pull/1' }
    const seed = { fix_attempts: [attempt(1), attempt(2, same), attempt(3, { pr_url: 'https://github.com/acme/app/pull/1/' })], fix_reviews: [review(1, 'hold')] }
    expect(await readOpenFixPrs(db(seed), P, NOW)).toEqual({ counted: 0, waitingForRead: 1 })
  })

  it.each(['fix_reviews', 'fix_quality_checks', 'fix_hold_decisions', 'fix_change_requests'])('%s unreadable: every open PR counts', async (table) => {
    const seed = { fix_attempts: five, fix_reviews: five.map((_, i) => review(i + 1, 'hold')) }
    expect(await readOpenFixPrs(db(seed, (t) => (t === table ? 'timeout' : null)), P, NOW)).toEqual({ counted: 5, waitingForRead: 0 })
  })

  it('the PRs themselves unreadable: an error, never 0 open', async () => {
    expect(await readOpenFixPrs(db({}, (t) => (t === 'fix_attempts' ? 'timeout' : null)), P, NOW)).toEqual({ error: expect.any(String) })
  })
})

it('the reason names one PR in the singular', () => {
  const r = decideOpenPrCap(1, 1, 1)
  expect(r.allowed === false && r.reason).toMatch(/^Skipped: 1 Mushi Mushi fix is open and not finished\. 1 more waits only for you to read and does not count\. /)
})
