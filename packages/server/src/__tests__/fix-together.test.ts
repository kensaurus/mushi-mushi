/**
 * "Fix selected together" (ADR 0111): which selected reports go in, why the
 * others do not, the fewest pull requests, and the combined packet.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixPrBody } from '../../supabase/functions/_shared/fix-agent-contract.ts'
import {
  composeTogetherPacket,
  interleaveTogetherFiles,
  mushiReportLines,
  planTogether,
  togetherMaxFiles,
  togetherPerPr,
  togetherRagQuery,
  togetherReportIdsOf,
  togetherReportView,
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
    expect(togetherSkip(rep('a'), 'a', facts({ claimed: new Set(['a']) }))?.reason).toBe('An agent is working on it right now.')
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
    expect(out).toMatch(/^# Fix these 3 Mushi Mushi reports in one pull request/)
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

describe('a combined cloud dispatch', () => {
  it('reads the other reports from dispatch_metadata.together, never the lead twice', () => {
    expect(togetherReportIdsOf({ together: { report_ids: ['lead', 'a', 'b', 'a', 7] } }, 'lead')).toEqual(['a', 'b'])
    expect(togetherReportIdsOf({ trigger: 'manual' }, 'lead')).toEqual([])
    expect(togetherReportIdsOf(null, 'lead')).toEqual([])
  })

  it('shows the edge fix model every report, numbered, keeping the lead evidence', () => {
    const lead = { id: 'l', summary: 'Pay dead', description: 'tap pay', category: 'bug', environment: { url: 'https://x' }, stage2_analysis: { rootCause: 'unbound', category: 'bug' }, reproduction_steps: ['open'] }
    const other = { id: 'o', summary: 'Total wrong', description: 'sum off', stage2_analysis: { rootCause: 'float math' }, reproduction_steps: ['add two'] }
    const v = togetherReportView(lead, [other])
    expect(v.summary).toBe('2 bugs fixed together: Pay dead; Total wrong')
    expect(v.description).toContain('Report 2 of 2 (o): Total wrong')
    expect((v.stage2_analysis as { rootCause: string }).rootCause).toBe('Report 1 of 2 (l): unbound\nReport 2 of 2 (o): float math')
    expect((v.stage2_analysis as { category: string }).category).toBe('bug')
    expect(v.reproduction_steps).toEqual(['[Report 1] open', '[Report 2] add two'])
    expect(v.environment).toEqual({ url: 'https://x' })
    expect(togetherReportView(lead, [])).toBe(lead)
  })

  it('opens a PR whose body lists one Mushi report line per report, lead first', () => {
    const body = fixPrBody({ reportId: 'l', whatBroke: 'Pay dead', whatChanged: 'bound it', files: [], evidence: null, alsoReports: [{ id: 'o', summary: 'Total wrong' }] })
    expect(body.startsWith('Mushi report: l\nMushi report: o\n')).toBe(true)
    expect(body).toContain('## What broke\n- Pay dead\n- Total wrong')
    // One report: the body is as before.
    expect(fixPrBody({ reportId: 'l', whatBroke: 'Pay dead', whatChanged: null, files: [], evidence: null })).toMatch(/^Mushi report: l\n\n## What broke\nPay dead/)
  })
})

// 2026-12-05: a combined cloud fix of two design findings searched the code once, with the combined
// summary and the lead's page, and found neither finding's files ("the supplied files do not contain the
// components"). Each report now searches with its own words and page, and the files take turns.
describe("a combined fix finds each report's code", () => {
  const file = (filePath: string, similarity = 0.5) => ({ filePath, similarity })

  it('takes the files in turns, best first from each report, each file once', () => {
    const lead = [file('apps/admin/src/pages/PipelinePage.tsx', 0.9), file('apps/admin/src/components/Legend.tsx', 0.8), file('shared.ts')]
    const other = [file('apps/admin/src/pages/McpPage.tsx', 0.4), file('shared.ts'), file('apps/admin/src/lib/editorKeys.ts', 0.3)]
    expect(interleaveTogetherFiles([lead, other]).map((f) => f.filePath)).toEqual([
      'apps/admin/src/pages/PipelinePage.tsx',
      'apps/admin/src/pages/McpPage.tsx',
      'apps/admin/src/components/Legend.tsx',
      'shared.ts',
      'apps/admin/src/lib/editorKeys.ts',
    ])
    expect(interleaveTogetherFiles([lead])).toEqual(lead)
    expect(interleaveTogetherFiles([])).toEqual([])
  })

  it("searches with each report's own summary, action, page and the files it names", () => {
    expect(togetherRagQuery({ summary: 'Editor keys read as connected', user_intent: 'check my keys', component: '/mcp' })).toEqual({ symptom: 'Editor keys read as connected', action: 'check my keys', component: '/mcp', named: [] })
    expect(togetherRagQuery({ description: 'src/keys.ts reads the wrong field' }).named).toEqual(['src/keys.ts'])
    expect(togetherRagQuery({ description: 'x'.repeat(300) }).symptom).toHaveLength(200)
    expect(togetherRagQuery({})).toEqual({ symptom: '', action: '', component: '', named: [] })
  })

  it('reads four more files per extra report, at most 16', () => {
    expect(togetherMaxFiles(1)).toBe(8)
    expect(togetherMaxFiles(2)).toBe(12)
    expect(togetherMaxFiles(3)).toBe(16)
    expect(togetherMaxFiles(6)).toBe(16)
  })

  it('the cloud fix worker uses them for a combined fix', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
    expect(src).toMatch(/\[leadReport, \.\.\.others\]\.map\(\(r\) =>\s*getRelevantCodeWithReason\(db, dispatch\.project_id, togetherRagQuery\(r\)\)/)
    expect(src).toContain('codeFiles = interleaveTogetherFiles(perReport);')
    expect(src).toContain('maxFiles: others.length ? togetherMaxFiles(others.length + 1) : undefined,')
    expect(src).toContain('maxFiles: args.maxFiles ?? FULL_CONTEXT_LIMITS.maxFiles,')
  })
})
