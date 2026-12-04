/**
 * "Fix selected together" (ADR 0111): which selected reports go in, why the
 * others do not, the fewest pull requests, and the combined packet.
 */
import { describe, expect, it } from 'vitest'
import {
  composeTogetherPacket,
  mushiReportLines,
  planTogether,
  togetherPerPr,
  togetherSkip,
  TOGETHER_MAX_PER_PR,
  TOGETHER_PACKET_MAX,
  type TogetherFacts,
  type TogetherReport,
} from '../../supabase/functions/_shared/fix-together.ts'

const P = 'p1'
const rep = (id: string, over: Partial<TogetherReport> = {}): TogetherReport => ({ id, project_id: P, status: 'classified', summary: `bug ${id}`, ...over })
const facts = (over: Partial<TogetherFacts> = {}): TogetherFacts => ({
  projectId: P,
  attempts: new Map(),
  inFlight: new Set(),
  claimed: new Set(),
  hasRepo: true,
  ...over,
})
const attempt = (report_id: string, over: Record<string, unknown> = {}) => ({
  report_id,
  status: 'failed',
  agent: 'mcp',
  pr_url: null,
  pr_state: null,
  merged_at: null,
  error: null,
  created_at: '2026-12-01T00:00:00Z',
  ...over,
})

describe('togetherSkip', () => {
  it('lets an open report with no live fix in', () => {
    expect(togetherSkip(rep('a'), 'a', facts())).toBeNull()
    // A failed earlier attempt does not stop it.
    expect(togetherSkip(rep('a'), 'a', facts({ attempts: new Map([['a', [attempt('a')]]]) }))).toBeNull()
  })

  it('says why each kind of report stays out', () => {
    expect(togetherSkip(undefined, 'x', facts())?.code).toBe('not_found')
    expect(togetherSkip(rep('a', { project_id: 'other' }), 'a', facts())?.code).toBe('not_found')
    expect(togetherSkip(rep('a', { status: 'fixed' }), 'a', facts())).toMatchObject({ code: 'closed', reason: 'Already closed (fixed).' })
    expect(togetherSkip(rep('a', { status: 'dismissed' }), 'a', facts())?.code).toBe('closed')
    expect(togetherSkip(rep('a', { lane: 'signal' }), 'a', facts())?.code).toBe('not_fixable')
    expect(togetherSkip(rep('a', { user_category: 'feature_request' }), 'a', facts())?.code).toBe('not_fixable')
    const merged = facts({ attempts: new Map([['a', [attempt('a', { merged_at: '2026-12-02T00:00:00Z', pr_url: 'https://github.com/o/r/pull/3' })]]]) })
    expect(togetherSkip(rep('a'), 'a', merged)?.reason).toMatch(/merged fix/)
    expect(togetherSkip(rep('a'), 'a', facts({ hasRepo: false }))?.code).toBe('no_repo')
  })

  it('names the open PR of a report already being fixed', () => {
    const open = facts({ attempts: new Map([['a', [attempt('a', { status: 'completed', pr_url: 'https://github.com/o/r/pull/41', pr_state: 'draft' })]]]) })
    expect(togetherSkip(rep('a'), 'a', open)).toMatchObject({ code: 'already_fixing', reason: 'Already being fixed in PR #41.' })
    expect(togetherSkip(rep('a'), 'a', facts({ inFlight: new Set(['a']) }))?.reason).toBe('A fix is already running for it.')
    expect(togetherSkip(rep('a'), 'a', facts({ claimed: new Set(['a']) }))?.reason).toBe('A local worker is fixing it right now.')
  })

  it('keeps out a report whose earlier fix went to another repository', () => {
    const f = facts({ repoId: 'repo-web', repoName: 'o/web', attempts: new Map([['a', [attempt('a', { repo_id: 'repo-api' })]]]) })
    expect(togetherSkip(rep('a'), 'a', f)).toMatchObject({ code: 'different_repo', reason: 'Its code is in another repository than o/web. Fix it on its own.' })
    expect(togetherSkip(rep('a'), 'a', { ...f, attempts: new Map([['a', [attempt('a', { repo_id: 'repo-web' })]]]) })).toBeNull()
  })
})

describe('planTogether', () => {
  const reports = (ids: string[], over: Record<string, Partial<TogetherReport>> = {}) => new Map(ids.map((id) => [id, rep(id, over[id])]))

  it('puts every eligible report in one pull request, the first selected as lead', () => {
    const plan = planTogether(['c', 'a', 'b'], reports(['a', 'b', 'c']), facts())
    expect(plan).toEqual({ groups: [['c', 'a', 'b']], skipped: [], splitReason: null })
  })

  it('lists the skipped ones with their reason and drops repeats', () => {
    const plan = planTogether(['a', 'b', 'a', 'zz'], reports(['a', 'b'], { b: { status: 'fixed' } }), facts())
    expect(plan.groups).toEqual([['a']])
    expect(plan.skipped.map((s) => [s.reportId, s.code])).toEqual([['b', 'closed'], ['zz', 'not_found']])
  })

  it('splits into the fewest pull requests of near-equal size and says why', () => {
    const ids = Array.from({ length: 13 }, (_, i) => `r${i}`)
    const plan = planTogether(ids, reports(ids), facts())
    const per = togetherPerPr()
    expect(per).toBe(TOGETHER_MAX_PER_PR)
    expect(plan.groups.length).toBe(Math.ceil(13 / per))
    expect(plan.groups.map((g) => g.length)).toEqual([5, 4, 4])
    expect(plan.groups.flat()).toEqual(ids)
    expect(plan.splitReason).toMatch(/^13 reports make 3 pull requests: at most 6 go in one/)
  })

  it('returns no group when nothing can go in', () => {
    expect(planTogether(['a'], reports(['a'], { a: { status: 'dismissed' } }), facts()).groups).toEqual([])
  })
})

describe('composeTogetherPacket', () => {
  const ctx = (id: string, extra = '') => ({
    id,
    summary: `Button ${id} does nothing${extra}`,
    severity: 'high',
    category: 'bug',
    component: 'Checkout',
    confidence: 0.9,
    rootCause: `The handler for ${id} is never bound.`,
    reproductionSteps: ['Open checkout', 'Tap pay'],
    suggestedFix: null,
  })

  it('has one fenced section per report and one task listing every report line', () => {
    const out = composeTogetherPacket([ctx('r-1'), ctx('r-2'), ctx('r-3')])
    expect(out).toMatch(/^# Fix these 3 Mushi reports in one pull request/)
    for (const [i, id] of ['r-1', 'r-2', 'r-3'].entries()) {
      expect(out).toContain(`## Report ${i + 1} of 3: ${id}`)
      expect(out).toContain(`The handler for ${id} is never bound.`)
    }
    expect(out.match(/<mushi_report/g)?.length).toBe(3)
    expect(out.match(/## Your task/g)?.length).toBe(1)
    expect(out).toContain(mushiReportLines(['r-1', 'r-2', 'r-3']))
    expect(out).not.toContain('# Fix this Mushi report:')
  })

  it('stays inside the budget with every report present and every fence closed', () => {
    const big = 'x'.repeat(30_000)
    const out = composeTogetherPacket([ctx('a', big), ctx('b', big), ctx('c', big)])
    expect(out.length).toBeLessThanOrEqual(TOGETHER_PACKET_MAX + 2_000)
    for (const id of ['a', 'b', 'c']) expect(out).toContain(`: ${id}`)
    expect(out.match(/<mushi_report/g)?.length).toBe(out.match(/<\/mushi_report>/g)?.length)
  })

  it("leaves the task to the worker's prompt with task none", () => {
    const out = composeTogetherPacket([ctx('a'), ctx('b')], { task: 'none' })
    expect(out).not.toContain('## Your task')
    expect(out).toContain('## Report 2 of 2: b')
  })
})
