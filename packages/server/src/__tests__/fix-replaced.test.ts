/**
 * FILE: packages/server/src/__tests__/fix-replaced.test.ts
 * PURPOSE: A merged PR that says it replaces a fix ("Supersedes #1197") makes the bug ask "Did #N ship
 *          this fix?" and changes nothing else by itself (BL-254; owner, 2026-12-30).
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  fetchPullRequest: vi.fn(),
  markPullRequestReady: vi.fn(),
  updatePullRequestBranch: vi.fn(),
  parseGithubRepoUrl: (url: string | null | undefined) => {
    const m = /github\.com\/([^/\s]+)\/([^/\s#?]+)/.exec(url ?? '')
    return m ? { owner: m[1], repo: m[2] } : null
  },
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn() }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ keepAlive: () => undefined }))
vi.mock('../../supabase/functions/_shared/report-pipelines-close.ts', () => ({ closeReportPipelines: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({
  decideFirstStep: () => 'not_first',
  emitFunnelStep: vi.fn(async () => undefined),
  funnelStepMemo: { claim: () => false, release: () => {} },
}))

import { deriveBugState, bugStateReportInput } from '../../supabase/functions/_shared/bug-state.ts'
import { foldedIntoOf } from '../../supabase/functions/_shared/fix-loop-status.ts'
import { deriveReportFixTruth } from '../../supabase/functions/_shared/fix-report-truth.ts'
import { askAboutReplacedFixes } from '../../supabase/functions/_shared/fix-replaced.ts'
import { findFoldingPr, shipCheckClosedFix, shipScanMergedPr } from '../../supabase/functions/_shared/fix-release-ship.ts'
import { ShipGithub, toPullFacts } from '../../supabase/functions/_shared/release-ship-github.ts'
import { replacesFix, saysItReplaces } from '../../supabase/functions/_shared/release-ship.ts'

const REPO = 'acme/app'
const REPORT = '57f0c6ba-1111-4222-8333-444455556666'
const NOW = new Date('2026-12-30T12:00:00Z')

describe('replacesFix', () => {
  it.each([
    ['Supersedes #1197 and #1201.', true],
    ['This replaces PR #1201', true],
    ['Supersedes #1197, #1201', true],
    [`Fixes MUSHI-${REPORT}`, true],
    ['Closes MUSHI-57F0C6BA.', true],
    ['Superseded by #1201', false],
    ['Does not replace #1201', false],
    ['Supersedes #12011', false],
    ['Supersedes #1197.\nSee also #1201', false],
    ['Refs MUSHI-57f0c6ba', false],
    ['', false],
  ])('%s → %s', (body, said) => {
    expect(replacesFix('fix: smaller copy', body, 1201, REPORT)).toBe(said)
    if (said) expect(saysItReplaces('fix: smaller copy', body)).toBe(true)
  })
})

const merged = (over: Row = {}) =>
  toPullFacts({
    number: 1203, state: 'closed', merged: true, merged_at: '2026-12-30T11:59:00Z', closed_at: '2026-12-30T11:59:00Z', created_at: '2026-12-30T09:00:00Z', updated_at: '2026-12-30T11:59:00Z',
    title: 'fix: smaller copy', body: 'Supersedes #1201.', html_url: `https://github.com/${REPO}/pull/1203`,
    head: { ref: 'fix/copy', sha: 'a'.repeat(40), repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } }, ...over,
  } as never)!

const ATTEMPT = { id: 'fa-1', project_id: 'p1', report_id: REPORT, status: 'completed', pr_url: `https://github.com/${REPO}/pull/1201`, pr_number: 1201, pr_state: 'open', branch: 'mushi/fix', merged_at: null, shipped_at: null, combined_into: null, created_at: '2026-12-29T09:00:00Z', updated_at: '2026-12-30T10:00:00Z' }
const seed = (attempt: Row = {}, report: Row = {}) =>
  makeFakeDb({ reports: [{ id: REPORT, project_id: 'p1', status: 'fixing', custom_metadata: { keep: 1 }, fix_pr_url: null, ...report }], fix_attempts: [{ ...ATTEMPT, ...attempt }], fix_events: [] }, { autoId: true })
type Db = ReturnType<typeof seed>
const ask = (db: Db, release = merged(), over: Row = {}) => askAboutReplacedFixes(db as never, { repo: REPO, release, projectIds: ['p1'], defaultBranch: 'main', now: NOW, ...over })
const reportOf = async (db: Db) => ((await db.from('reports').select('*').eq('id', REPORT).maybeSingle()).data ?? {}) as Row
const attemptsOf = async (db: Db) => ((await db.from('fix_attempts').select('*')).data ?? []) as unknown as Array<typeof ATTEMPT>
const stateOf = async (db: Db, asks?: Parameters<typeof deriveBugState>[0]['asks']) => {
  const report = await reportOf(db)
  const attempts = (await attemptsOf(db)) as never
  return deriveBugState({ report: bugStateReportInput({ ...report, source: 'widget', stage1_classification: {} }), truth: deriveReportFixTruth({ reportId: REPORT, report: report as never, attempts }), attempts, asks, now: NOW.getTime() })
}

describe('askAboutReplacedFixes', () => {
  it('a closed fix: the bug waits in Fixing and asks; nothing is marked fixed', async () => {
    const db = seed({ pr_state: 'closed' }, { status: 'classified', custom_metadata: { keep: 1, fix_rejected: { count: 1, pr_url: ATTEMPT.pr_url, at: 'x' } } })
    expect(await ask(db)).toEqual([REPORT])
    const report = await reportOf(db)
    expect(report.status).toBe('fixing')
    // It was not a rejected fix, and what else was on the report stays.
    expect(report.custom_metadata).toMatchObject({ keep: 1 })
    expect(report.custom_metadata).not.toHaveProperty('fix_rejected')
    expect(foldedIntoOf(report.custom_metadata)).toMatchObject({ pr_number: 1203, from_pr_number: 1201, replaces: true, merged_at: merged().mergedAt })
    expect((await attemptsOf(db))[0]).toMatchObject({ pr_state: 'closed', merged_at: null, shipped_at: null })
    const state = await stateOf(db)
    expect(state).toMatchObject({ state: 'needs_you', close_offered: true, action: { kind: 'link_shipped' } })
    expect(state.line).toBe('PR #1203 merged and says it replaces PR #1201. Did #1203 ship this fix? Say so, close the bug, or try the fix again.')
  })

  it('a fix whose PR is still open stays ready to review, and the line says which PR did the work', async () => {
    const db = seed()
    expect(await ask(db)).toEqual([REPORT])
    const state = await stateOf(db)
    expect(state.state).toBe('ready_to_review')
    expect(state.line).toMatch(/^PR #1203 merged and says it replaces PR #1201\. If it does, close PR #1201\. A fix is ready in PR #1201/)
    // triage_next_steps reads this to pass the question on instead of "merge when green".
    expect(state.replaced_by_pr).toBe(1203)
  })

  // Whatever else the open PR waits for, the bug names the PR that did the work.
  it.each([
    ['the agent could not make the changes', 'needs_you', {}, { state: 'needs_person', line: 'The agent could not make your change.' }],
    ['an agent is making the changes', 'drafting', {}, { state: 'making', line: 'Cursor is making your changes.' }],
    ['the AI review thinks it may be fixed already', 'needs_you', { auto_paused: { why: 'maybe_fixed', at: '2026-12-30T10:00:00Z' } }, null],
  ] as const)('an open fix where %s still says so', async (_case, expected, meta, asked) => {
    const db = seed({}, { custom_metadata: { keep: 1, ...meta } })
    const asks = asked ? new Map([[ATTEMPT.id, { ...asked }]]) : undefined
    const before = await stateOf(db, asks)
    expect(before).toMatchObject({ state: expected })
    expect(before.replaced_by_pr).toBeUndefined()
    expect(await ask(db)).toEqual([REPORT])
    const state = await stateOf(db, asks)
    expect(state).toMatchObject({ state: expected, replaced_by_pr: 1203 })
    expect(state.line).toBe(`PR #1203 merged and says it replaces PR #1201. If it does, close PR #1201. ${before.line}`)
  })

  it('asks once: an answer already given is not asked for again when GitHub sends the merge twice', async () => {
    const db = seed({ pr_state: 'closed' })
    expect(await ask(db)).toEqual([REPORT])
    expect(await ask(db)).toEqual([])
    // "It didn't ship" puts the bug back to Diagnosed.
    await db.from('reports').update({ status: 'classified' }).eq('id', REPORT)
    expect(await ask(db)).toEqual([])
    expect((await reportOf(db)).status).toBe('classified')
    await db.from('reports').update({ status: 'dismissed' }).eq('id', REPORT)
    expect(await ask(db)).toEqual([])
  })

  it.each([
    ['another branch', merged({ base: { ref: 'dev', repo: { full_name: REPO } } })],
    ['a fork', merged({ head: { ref: 'x', sha: 'a'.repeat(40), repo: { full_name: 'other/app' } } })],
    ['a revert', merged({ title: 'Revert "fix: copy"' })],
    ['not merged', merged({ merged: false, merged_at: null })],
    ['another number', merged({ body: 'Supersedes #1300.' })],
    ['merged before the fix opened', merged({ merged_at: '2026-12-28T00:00:00Z' })],
  ])('asks nothing: %s', async (_why, pr) => {
    const db = seed()
    expect(await ask(db, pr)).toEqual([])
    expect((await reportOf(db)).custom_metadata).toEqual({ keep: 1 })
  })

  it('asks nothing about a fix in another repository', async () => {
    expect(await ask(seed({ pr_url: 'https://github.com/acme/other/pull/1201' }))).toEqual([])
  })

  it('a bug that is already closed stays closed', async () => {
    const db = seed({ pr_state: 'closed' }, { status: 'fixed' })
    expect(await ask(db)).toEqual([])
    expect((await reportOf(db)).status).toBe('fixed')
  })
})

// #1203 merged first, and #1201 is closed afterwards: the close finds the PR that replaces it.
describe('closing a fix that a merged PR says it replaces', () => {
  const LINES = '@@ -1,0 +1,4 @@\n+const first = readTheFirstThing()\n+const second = readTheSecondThing()\n+const third = joinBoth(first, second)\n+export const answer = third.value'
  const pull = (n: number, over: Row = {}) => ({
    number: n, state: 'closed', merged_at: null, closed_at: '2026-12-30T11:00:00Z', created_at: '2026-12-29T09:00:00Z', updated_at: '2026-12-30T11:00:00Z', title: `fix: thing ${n}`, body: null,
    html_url: `https://github.com/${REPO}/pull/${n}`, head: { ref: `b${n}`, sha: String(n).padStart(40, '0'), repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } }, ...over,
  })
  const BATCH = pull(1203, { merged_at: '2026-12-30T10:30:00Z', body: 'Supersedes #1201.', merge_commit_sha: 'c'.repeat(40) })
  /** Even with the very same lines: its words say "replaces", so a person answers. */
  const gh = () =>
    new ShipGithub((async (url: string) => {
      const path = url.replace(/^https:\/\/api\.github\.com\/repos\/acme\/app/i, '').split('?')[0]
      const body =
        path === '' ? { default_branch: 'main' }
        : path === '/pulls' ? (/state=open/.test(url) ? [] : [BATCH, pull(1201)])
        : path === '/pulls/1203' ? BATCH
        : path === '/pulls/1201' ? pull(1201)
        : /\/files$/.test(path) ? [{ filename: 'src/a.ts', status: 'modified', patch: LINES }]
        : []
      return new Response(JSON.stringify(body), { status: 200 })
    }) as never, 'ghs_token', 60)

  it('is found, marked as a claim', async () => {
    expect(await findFoldingPr(gh(), ATTEMPT, NOW)).toEqual({ number: 1203, url: `https://github.com/${REPO}/pull/1203`, replaces: true })
  })

  it('the scan of the merge ships nothing either, whichever of the two runs first', async () => {
    const db = seed({ pr_state: 'closed' })
    await ask(db)
    expect(await shipScanMergedPr(db as never, gh(), { repo: REPO, release: merged(), projectIds: ['p1'], now: NOW, defaultBranch: 'main' })).toBe(0)
    expect((await attemptsOf(db))[0].shipped_at).toBeNull()
  })

  it('makes the bug ask, and never ships the fix by itself', async () => {
    const db = seed({ pr_state: 'closed' }, { custom_metadata: { folded_into: { pr_number: 1203, pr_url: `https://github.com/${REPO}/pull/1203`, from_pr_number: 1201, at: '2026-12-30T11:00:00Z', replaces: true } } })
    expect(await shipCheckClosedFix(db as never, gh(), (await attemptsOf(db))[0] as never, { now: NOW })).toEqual({ match: null, promoted: false })
    expect((await attemptsOf(db))[0].shipped_at).toBeNull()
    expect(foldedIntoOf((await reportOf(db)).custom_metadata)).toMatchObject({ merged_at: '2026-12-30T10:30:00Z', replaces: true })
  })
})
