/**
 * FILE: packages/server/src/__tests__/fix-release-ship.test.ts
 * PURPOSE: A closed fix whose change shipped in a release PR is merged
 *          (console batch 4, W1; live walk 2026-12-01: #1214 shipped in #1217).
 *          The GitHub reads (cached, budgeted), the promotion through
 *          finalizeFixMerge (source 'release_train', merged_via_pr_* in their
 *          own update), the double-count guard, the dry-run backfill and the
 *          merged-PR scan.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'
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

import { findFoldingPr, findReleaseForClosedFix, promoteShippedFix, reconcileReleaseShips, shipCheckClosedFix, shipScanMergedPr } from '../../supabase/functions/_shared/fix-release-ship.ts'
import { ShipGithub, toPullFacts } from '../../supabase/functions/_shared/release-ship-github.ts'
import { dispatchPluginEventDetached } from '../../supabase/functions/_shared/plugins.ts'
import { notifyTeamFixEvent } from '../../supabase/functions/_shared/team-notify.ts'
import { notifyReportStatusTransition } from '../../supabase/functions/_shared/report-status-notify.ts'

const REPO = 'kensaurus/mushi-mushi'
const FIX_SHA = 'f'.repeat(40)
const NOW = new Date('2026-12-01T00:00:00Z')

const rawPull = (n: number, over: Record<string, unknown> = {}) => ({
  number: n,
  state: 'closed',
  merged_at: null,
  closed_at: '2026-11-21T08:00:00Z',
  created_at: '2026-11-20T09:00:00Z',
  updated_at: '2026-11-22T10:00:00Z',
  title: `fix: thing ${n}`,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${n}`,
  head: { ref: `mushi/fix-${n}`, sha: n === 1214 ? FIX_SHA : String(n).padStart(40, '0') },
  base: { ref: 'master' },
  ...over,
})

const RELEASE = rawPull(1217, {
  merged_at: '2026-11-22T10:00:00Z',
  closed_at: '2026-11-22T10:00:00Z',
  title: 'release(console): batch (#1210, #1211, #1212, #1213, #1214, #1215, #1216) (#1217)',
  head: { ref: 'release/console-batch', sha: 'e'.repeat(40) },
})
const SUPERSEDER = rawPull(1220, { merged_at: '2026-11-23T10:00:00Z', title: 'fix(repo): smaller copy (#1220)', body: 'Supersedes #1214.' })

/** The lines of fix #1214, and of a release that carries them. */
const FIX_PATCH = ['@@ -1,1 +1,4 @@', '+export function cleanupLabel(n: number) {', "+  return n === 0 ? 'Nothing to clean' : `Delete ${n}`", '+// plain words for the owner'].join('\n')
const LANDED = { 1214: FIX_PATCH, 1217: FIX_PATCH }

function github(opts: { releaseCommits?: string[]; patches?: Record<number, string> } = {}) {
  const calls: string[] = []
  const fetchImpl = async (url: string) => {
    const u = new URL(url)
    calls.push(`${u.pathname}${u.search}`)
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-remaining': '4000' } })
    const base = `/repos/${REPO}`
    if (u.pathname === base) return json({ default_branch: 'master' })
    if (u.pathname === `${base}/pulls`) return json([RELEASE, SUPERSEDER, rawPull(1199, { merged_at: '2026-11-25T00:00:00Z', title: 'docs: readme (#1199)' })])
    if (u.pathname === `${base}/pulls/1214`) return json(rawPull(1214))
    if (u.pathname === `${base}/pulls/1215`) return json(rawPull(1215))
    if (u.pathname === `${base}/pulls/1217`) return json(RELEASE)
    if (u.pathname === `${base}/pulls/1217/commits`) return json((opts.releaseCommits ?? ['a'.repeat(40), FIX_SHA]).map((sha) => ({ sha })))
    const files = /\/pulls\/(\d+)\/files$/.exec(u.pathname)
    if (files) return json(opts.patches?.[Number(files[1])] ? [{ filename: 'src/a.ts', status: 'modified', patch: opts.patches[Number(files[1])] }] : [])
    return json({}, 404)
  }
  return { gh: new ShipGithub(fetchImpl as never, 'ghs_token', 40), calls, fetchImpl: fetchImpl as never }
}

describe('findReleaseForClosedFix', () => {
  it('#1214 shipped in #1217: the release carries its head commit, and its lines are in the final diff', async () => {
    const { gh, calls } = github({ patches: LANDED })
    const fix = toPullFacts(rawPull(1214))!
    const m = await findReleaseForClosedFix(gh, REPO, fix, NOW)
    expect(m).toMatchObject({ evidence: 'commit', release: { number: 1217, url: `https://github.com/${REPO}/pull/1217` } })
    // The superseding PR and the unrelated docs PR are never read closely.
    expect(calls.some((c) => c.includes('/pulls/1220/'))).toBe(false)
    expect(calls.some((c) => c.includes('/pulls/1199/'))).toBe(false)
  })

  it('the release carries its head commit, but a later commit there undid it: not shipped', async () => {
    const { gh } = github({ patches: { 1214: FIX_PATCH, 1217: '@@ -1,1 +1,2 @@\n+export const somethingElse = true' } })
    expect(await findReleaseForClosedFix(gh, REPO, toPullFacts(rawPull(1214))!, NOW)).toBeNull()
  })

  it('reads the merged list and the release commits once per run, for every fix it checks', async () => {
    const { gh, calls } = github({ releaseCommits: ['a'.repeat(40)] })
    await findReleaseForClosedFix(gh, REPO, toPullFacts(rawPull(1214))!, NOW)
    await findReleaseForClosedFix(gh, REPO, toPullFacts(rawPull(1215))!, NOW)
    expect(calls.filter((c) => c.startsWith(`/repos/${REPO}/pulls?`))).toHaveLength(1)
    expect(calls.filter((c) => c.endsWith('/pulls/1217/commits?per_page=100&page=1'))).toHaveLength(1)
  })

  it('stops reading at its budget and answers "not found", never a guess', async () => {
    const { calls } = github()
    const tight = new ShipGithub((async (url: string) => {
      calls.push(url)
      return new Response(JSON.stringify({ default_branch: 'master' }), { status: 200 })
    }) as never, 't', 1)
    expect(await findReleaseForClosedFix(tight, REPO, toPullFacts(rawPull(1214))!, NOW)).toBeNull()
    expect(tight.calls).toBe(1)
  })
})

const ATTEMPT = {
  id: 'fa-1214',
  project_id: 'proj-1',
  report_id: 'rep-1',
  agent: 'claude_code',
  branch: 'mushi/fix-1214',
  commit_sha: FIX_SHA,
  pr_url: `https://github.com/${REPO}/pull/1214`,
  pr_number: 1214,
  merged_at: null,
  pr_state: 'closed',
  created_at: '2026-11-20T09:00:00Z',
}

const MATCH = {
  release: { number: 1217, title: 'release', body: null, url: `https://github.com/${REPO}/pull/1217`, mergedAt: '2026-11-22T10:00:00Z', baseRef: 'master' },
  evidence: 'commit' as const,
  overlap: null,
}

function scripted(opts: { siblingMerged?: number; report?: Record<string, unknown> | null; closed?: unknown[]; members?: unknown[] } = {}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) return { data: opts.closed ?? [ATTEMPT] }
    if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, report_id')) return { data: opts.members ?? [] }
    if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: opts.siblingMerged ?? 0 } as never
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
    if (q.table === 'reports' && q.op === 'select') return { data: opts.report === undefined ? { id: 'rep-1', status: 'classified', reporter_token_hash: null, custom_metadata: { fix_rejected: { count: 1 }, keep: true } } : opts.report }
    if (q.table === 'reports' && q.op === 'update') return { data: { id: 'rep-1' } }
    return { data: null }
  })
}

describe('promoteShippedFix', () => {
  // The clock sits two hours after MATCH's release merged (2026-11-22T10:00Z): a ship seen in time.
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-22T12:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  // R11 (lead, 2026-12-07): fixes_succeeded is a Stripe meter (usage-aggregator). A fix found to have
  // shipped more than 24 h after its PR merged (the post-deploy sweep, a late link) is recorded as
  // shipped but never metered, so no customer is charged for an old fix after the fact.
  // Lead, same day: and no "fix merged" notice to the team or the fix.applied plugin event weeks late.
  // The ship stays on the bug's timeline ("Shipped in #N"), so the console still shows it.
  it('a ship recorded more than 24 h after the merge is recorded but not metered, and sends no notice', async () => {
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    const { db, queries } = scripted()
    expect((await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)).promoted).toBe(true)
    expect(findQueries(queries, 'fix_attempts', 'update')[0]!.payload).toMatchObject({ merged_via_pr_number: 1217 })
    expect(findQueries(queries, 'fix_events', 'insert')[0]!.payload).toMatchObject({ label: 'Shipped in #1217' })
    expect(findQueries(queries, 'usage_events', 'insert').filter((q) => (q.payload as { event_name?: string }).event_name === 'fixes_succeeded')).toHaveLength(0)
    expect(vi.mocked(dispatchPluginEventDetached).mock.calls.filter((c) => c[2] === 'fix.applied')).toHaveLength(0)
    expect(vi.mocked(notifyTeamFixEvent)).not.toHaveBeenCalled()
    vi.setSystemTime(new Date('2026-11-23T09:59:00Z'))
    const fresh = scripted()
    await promoteShippedFix(fresh.db as never, ATTEMPT, MATCH, REPO)
    expect(findQueries(fresh.queries, 'usage_events', 'insert').filter((q) => (q.payload as { event_name?: string }).event_name === 'fixes_succeeded').length).toBeGreaterThan(0)
    expect(vi.mocked(dispatchPluginEventDetached)).toHaveBeenCalledWith(expect.anything(), ATTEMPT.project_id, 'fix.applied', expect.anything())
    expect(vi.mocked(notifyTeamFixEvent)).toHaveBeenCalledWith(expect.anything(), ATTEMPT.project_id, ATTEMPT.report_id, 'fix_merged', expect.anything())
  })

  // R11: the close check now ships named folds, and one owner report it reaches is already Verified.
  // R11 backfill (lead, 2026-12-07): Resolved joins them; the post-deploy sweep would have moved 5 resolved bugs to Fixed.
  it('never moves a Verified, Resolved or Dismissed bug to Fixed', async () => {
    for (const status of ['verified', 'resolved', 'dismissed']) {
      const { db, queries } = scripted({ report: { id: 'rep-1', status, reporter_token_hash: null, custom_metadata: {} } })
      await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed'), status).toBe(false)
    }
  })

  // R11 backfill (lead, 2026-12-07): a ship seen more than 24 h after its merge still closes the bug as Fixed
  // and stays on its timeline, but tells no one: no reporter notice, no report.status_changed event (up to
  // 36 reporters would have heard weeks late). Seen within 24 h, both go out as before.
  it('a late ship changes the status silently; one seen within 24 h still notifies', async () => {
    const withReporter = { id: 'rep-1', status: 'triaged', reporter_token_hash: 'hash-1', custom_metadata: {} }
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    const late = scripted({ report: withReporter })
    expect((await promoteShippedFix(late.db as never, ATTEMPT, MATCH, REPO)).promoted).toBe(true)
    expect(findQueries(late.queries, 'reports', 'update')[0]!.payload).toMatchObject({ status: 'fixed' })
    expect(findQueries(late.queries, 'fix_events', 'insert')[0]!.payload).toMatchObject({ label: 'Shipped in #1217' })
    expect(vi.mocked(notifyReportStatusTransition)).not.toHaveBeenCalled()
    expect(vi.mocked(dispatchPluginEventDetached).mock.calls.filter((c) => c[2] === 'report.status_changed')).toHaveLength(0)

    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-11-22T12:00:00Z'))
    const fresh = scripted({ report: withReporter })
    await promoteShippedFix(fresh.db as never, ATTEMPT, MATCH, REPO)
    expect(vi.mocked(notifyReportStatusTransition)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reportId: ATTEMPT.report_id, newStatus: 'fixed', previousStatus: 'triaged' }))
    expect(vi.mocked(dispatchPluginEventDetached).mock.calls.filter((c) => c[2] === 'report.status_changed').length).toBeGreaterThan(0)
  })

  it('records the fix as SHIPPED in the release (its own closed PR stays closed, never merged), metered once', async () => {
    const { db, queries } = scripted()
    const res = await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)
    expect(res.promoted).toBe(true)
    const updates = findQueries(queries, 'fix_attempts', 'update')
    // 2026-12-05: model records, per-model trust and the quality gate's track record read merged_at;
    // a batch that carried the change is not the attempt's own merge.
    expect(updates[0].payload).toEqual({
      shipped_at: '2026-11-22T10:00:00.000Z',
      merged_via_pr_number: 1217,
      merged_via_pr_url: `https://github.com/${REPO}/pull/1217`,
      // The batch carried the fix's head commit: its diff landed unchanged.
      shipped_as_is: true,
    })
    for (const u of updates) {
      expect(u.payload).not.toHaveProperty('merged_at')
      expect(u.payload).not.toHaveProperty('pr_state')
    }
    const [event] = findQueries(queries, 'fix_events', 'insert')
    expect(event.payload).toMatchObject({ label: 'Shipped in #1217', status: 'ok', dedupe_key: 'release_ship:fa-1214' })
    // The bug is Fixed, and the ADR 0063 "fix rejected" mark is gone.
    const reportUpdates = findQueries(queries, 'reports', 'update')
    expect(reportUpdates[0].payload).toMatchObject({ status: 'fixed' })
    expect(reportUpdates.at(-1)!.payload).toEqual({ custom_metadata: { keep: true } })
    const [usage] = findQueries(queries, 'usage_events', 'insert')
    expect(usage.payload).toMatchObject({ event_name: 'fixes_succeeded', metadata: { source: 'release_train', merged_via_pr_number: 1217 } })
  })

  it('writes the regression watch row (fix_merge_gates) at the release merge commit, so the 72 h watch sees a folded fix', async () => {
    const { db, queries } = scripted()
    const merge = 'f'.repeat(40)
    await promoteShippedFix(db as never, ATTEMPT, { ...MATCH, release: { ...MATCH.release, mergeSha: merge } }, REPO)
    const [row] = findQueries(queries, 'fix_merge_gates', 'upsert')
    expect(row!.payload).toMatchObject({ fix_attempt_id: 'fa-1214', project_id: 'proj-1', report_id: 'rep-1', head_sha: FIX_SHA, merge_sha: merge, merged_at: '2026-11-22T10:00:00Z' })
  })

  // S-D (lead 2026-12-06): 56 members of combined fixes shipped on 12-05 had no watch row.
  it('a combined fix also writes the watch row for each member it carries, at the same merge', async () => {
    const members = [
      { id: 'fa-m1', report_id: 'rep-m1', project_id: 'proj-1', pr_url: ATTEMPT.pr_url, pr_number: 1214 },
      { id: 'fa-m2', report_id: 'rep-m2', project_id: 'proj-1', pr_url: ATTEMPT.pr_url, pr_number: 1214 },
    ]
    const { db, queries } = scripted({ members })
    const merge = 'f'.repeat(40)
    await promoteShippedFix(db as never, ATTEMPT, { ...MATCH, release: { ...MATCH.release, mergeSha: merge } }, REPO)
    const rows = findQueries(queries, 'fix_merge_gates', 'upsert').map((q) => q.payload as Record<string, unknown>)
    expect(rows.map((r) => r.fix_attempt_id)).toEqual(['fa-1214', 'fa-m1', 'fa-m2'])
    for (const r of rows.slice(1)) expect(r).toMatchObject({ head_sha: FIX_SHA, merge_sha: merge, merged_at: '2026-11-22T10:00:00Z', gates: [], passed: false })
    expect(rows[2]).toMatchObject({ report_id: 'rep-m2' })
  })

  it('writes no watch row when the release merge commit is unknown (never a made-up sha)', async () => {
    const { db, queries } = scripted()
    await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)
    expect(findQueries(queries, 'fix_merge_gates')).toEqual([])
  })

  it('content evidence ships the fix but not as-is: its diff may have changed in the batch', async () => {
    const { db, queries } = scripted()
    expect((await promoteShippedFix(db as never, ATTEMPT, { ...MATCH, evidence: 'listed_content', overlap: 0.9 }, REPO)).promoted).toBe(true)
    expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toMatchObject({ shipped_as_is: false, merged_via_pr_number: 1217 })
  })

  it('content-only evidence never adds a second merged fix to a report', async () => {
    const { db, queries } = scripted({ siblingMerged: 1 })
    const res = await promoteShippedFix(db as never, ATTEMPT, { ...MATCH, evidence: 'content', overlap: 0.95 }, REPO)
    expect(res).toEqual({ promoted: false, reason: 'sibling_merged' })
    expect(findQueries(queries, 'fix_attempts', 'update')).toHaveLength(0)
  })
})

describe('reconcileReleaseShips', () => {
  it('the backfill dry run lists the match with its evidence and writes nothing', async () => {
    const { db, queries } = scripted()
    const { fetchImpl } = github({ patches: LANDED })
    const out = await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: fetchImpl, dryRun: true, days: 60, revisitMs: 0 })
    expect(out).toMatchObject({ scanned: 1, dryRun: true, shipped: [{ fixAttemptId: 'fa-1214', prNumber: 1214, releaseNumber: 1217, evidence: 'commit', promoted: false }] })
    expect(queries.filter((q) => q.op !== 'select')).toHaveLength(0)
  })

  it('the sweep promotes, and stamps a visit that found nothing', async () => {
    const { db, queries } = scripted({ closed: [ATTEMPT, { ...ATTEMPT, id: 'fa-1215', pr_number: 1215, pr_url: `https://github.com/${REPO}/pull/1215`, commit_sha: null }] })
    const { fetchImpl } = github({ patches: LANDED })
    const out = await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: fetchImpl })
    expect(out.shipped.map((s) => [s.fixAttemptId, s.promoted])).toEqual([['fa-1214', true]])
    const stamps = findQueries(queries, 'fix_attempts', 'update').filter((u) => Object.keys(u.payload as object).join() === 'updated_at')
    expect(stamps).toHaveLength(1)
  })
})

// Report 17d139cb: a combined fix's lead moved on to its own pull request, and the members were folded
// into another one. Only leads were ever checked, so the members stayed in Fixing after it merged.
describe('members of a combined fix folded into a pull request of their own', () => {
  const MEMBER = { ...ATTEMPT, id: 'fa-child', report_id: 'rep-child', combined_into: 'fa-1214' }
  const LINES = '@@ -1,0 +1,4 @@\n+const first = readTheFirstThing()\n+const second = readTheSecondThing()\n+const third = joinBoth(first, second)\n+export const answer = third.value'
  /** The batch carries the fix's lines, not its commit. */
  const batch = (same = true) => github({ releaseCommits: ['a'.repeat(40)], patches: { 1214: LINES, 1217: same ? LINES : '@@ -1,0 +1,1 @@\n+const other = somethingElseEntirely()' } })
  const fold = (number: number) => ({ folded_into: { pr_number: number, pr_url: `https://github.com/${REPO}/pull/${number}`, from_pr_number: 1214, at: '2026-11-21T00:00:00Z' } })

  function combined(opts: { fold?: number; status?: string; leadShipped?: number } = {}) {
    const child = { id: 'rep-child', status: opts.status ?? 'fixing', reporter_token_hash: null, custom_metadata: fold(opts.fold ?? 1217) }
    return createFakeDb((q: FakeQuery) => {
      if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) {
        const leads = q.filters.some((f) => f.method === 'is' && f.args[0] === 'combined_into')
        return { data: leads ? [ATTEMPT] : [MEMBER] }
      }
      if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, report_id')) return { data: [] }
      if (q.table === 'fix_attempts' && q.op === 'select') {
        // The lead's report already shipped through a newer fix; the member's has not.
        return { data: null, count: q.filters.some((f) => f.args.includes('rep-child')) ? 0 : (opts.leadShipped ?? 1) } as never
      }
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: 'x' } }
      if (q.table === 'reports' && q.op === 'select') {
        const isList = q.filters.some((f) => f.method === 'in')
        const isChild = isList || q.filters.some((f) => f.args.includes('rep-child'))
        const row = isChild ? child : { id: 'rep-1', status: 'fixed', reporter_token_hash: null, custom_metadata: {} }
        return { data: isList ? [row] : row }
      }
      if (q.table === 'reports' && q.op === 'update') return { data: { id: 'rep-child' } }
      return { data: null }
    })
  }
  const touched = (queries: FakeQuery[], id: string) => findQueries(queries, 'fix_attempts', 'update').filter((u) => u.filters.some((f) => f.args.includes(id))).map((u) => u.payload as Record<string, unknown>)

  it('the sweep ships the member with its batch, and first detaches it from the lead', async () => {
    const { db, queries } = combined()
    const { fetchImpl } = batch()
    await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: fetchImpl })
    const writes = touched(queries, 'fa-child')
    expect(writes[0]).toEqual({ combined_into: null })
    expect(writes.some((w) => w.shipped_at || w.merged_via_pr_number === 1217)).toBe(true)
  })

  it('asks a person when the batch merged without the member\'s lines, and leaves it on the lead', async () => {
    const { db, queries } = combined()
    const { fetchImpl } = batch(false)
    await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: fetchImpl })
    expect(touched(queries, 'fa-child')).toEqual([])
    const asked = findQueries(queries, 'reports', 'update').map((q) => q.payload as { custom_metadata?: { folded_into?: { merged_at?: string } } })
    expect(asked.some((p) => typeof p.custom_metadata?.folded_into?.merged_at === 'string')).toBe(true)
  })

  it('leaves a member alone when its report is no longer in Fixing', async () => {
    const { db, queries } = combined({ status: 'classified' })
    const { fetchImpl } = batch()
    await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: fetchImpl })
    expect(touched(queries, 'fa-child')).toEqual([])
  })

  it('the merged-PR scan checks members too, and only those folded into that pull request', async () => {
    for (const [n, ships] of [[1217, true], [1300, false]] as const) {
      const { db, queries } = combined({ fold: n })
      const { gh } = batch()
      await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts(RELEASE)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })
      expect(touched(queries, 'fa-child').some((w) => w.merged_via_pr_number === 1217), String(n)).toBe(ships)
    }
  })

  it('a dry run writes nothing', async () => {
    const { db, queries } = combined()
    const { fetchImpl } = batch()
    await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: fetchImpl, dryRun: true, days: 60, revisitMs: 0 })
    expect(queries.filter((q) => q.op !== 'select')).toEqual([])
  })
})

describe('reconcileReleaseShips visit order', () => {
  // 2026-12-03: 22 fixes shipped in #1346 waited behind 434 older closed fixes (10 a tick).
  it('visits fixes opened in the last 48 h first, then the oldest visits, never one twice', async () => {
    const recentSince = new Date(NOW.getTime() - 48 * 3600_000).toISOString()
    const row = (id: string) => ({ ...ATTEMPT, id })
    const { db, queries } = createFakeDb((q: FakeQuery) => {
      if (q.table === 'fix_attempts' && q.op === 'select') {
        const since = q.filters.find((f) => f.method === 'gte' && f.args[0] === 'created_at')?.args[1]
        return { data: since === recentSince ? [row('recent')] : [row('old-1'), row('old-2'), row('old-3'), row('recent')] }
      }
      return { data: null }
    })
    // No GitHub token: every visit finds nothing and is stamped, in visit order.
    const out = await reconcileReleaseShips(db as never, { now: NOW, token: async () => null, limit: 3 })
    expect(out.scanned).toBe(3)
    const stamped = findQueries(queries, 'fix_attempts', 'update').map((u) => u.filters.find((f) => f.method === 'eq' && f.args[0] === 'id')?.args[1])
    expect(stamped).toEqual(['recent', 'old-1', 'old-2'])
  })
})

// BL-321: a fix is looked at when its pull request closes (the batch is still open then), and again only
// 6 hours later, so a batch that merged in between was missing from Releases for hours.
describe('a batch that merged since the last visit (BL-321)', () => {
  const now = new Date('2026-11-22T10:05:00Z')
  /** Closed and folded into #1217, visited an hour before #1217 merged at 10:00. */
  const seed = (fold: Row | null, over: Row = {}, report: Row = {}) =>
    makeFakeDb({
      reports: [{ id: 'rep-1', project_id: 'proj-1', status: 'fixing', reporter_token_hash: null, custom_metadata: fold ? { folded_into: { pr_url: `https://github.com/${REPO}/pull/1217`, pr_number: 1217, from_pr_number: 1214, at: '2026-11-22T08:59:00Z', ...fold } } : {}, ...report }],
      fix_attempts: [{ ...ATTEMPT, shipped_at: null, combined_into: null, updated_at: '2026-11-22T09:00:00Z', ...over }],
    }, { autoId: true })
  const sweep = async (db: ReturnType<typeof seed>, open = false) => {
    const g = github({ patches: LANDED })
    const fetchImpl = (async (url: string) => {
      const res = await (g.fetchImpl as (u: string) => Promise<Response>)(url)
      return open && url.endsWith('/pulls/1217') ? new Response(JSON.stringify({ ...RELEASE, state: 'open', merged_at: null }), { status: 200 }) : res
    }) as never
    return { out: await reconcileReleaseShips(db as never, { now, token: async () => 'ghs_token', fetch: fetchImpl, step: { visits: 3 } }), calls: g.calls }
  }

  it('links the fix in the next run of the sweep, not 6 hours after the last visit', async () => {
    const db = seed({})
    const { out } = await sweep(db)
    expect(out.shipped).toMatchObject([{ fixAttemptId: 'fa-1214', releaseNumber: 1217, promoted: true }])
    expect(db.table('fix_attempts')[0]).toMatchObject({ merged_via_pr_number: 1217, shipped_at: '2026-11-22T10:00:00.000Z' })
  })

  it('one that needs a step of its own gets it, though its last visit is less than 6 hours old', async () => {
    const db = seed({})
    const out = await reconcileReleaseShips(db as never, { now, token: async () => 'ghs_token', fetch: github({ patches: LANDED }).fetchImpl, step: { visits: 1, only: 'fa-1214' } })
    expect(out.shipped).toMatchObject([{ fixAttemptId: 'fa-1214', promoted: true }])
  })

  it('a batch that is still open costs one read, and the fix keeps its place', async () => {
    const db = seed({})
    const { out, calls } = await sweep(db, true)
    expect(calls).toEqual([`/repos/${REPO}/pulls/1217`])
    expect(out.scanned).toBe(0)
    expect(db.table('fix_attempts')[0]!.updated_at).toBe('2026-11-22T09:00:00Z')
  })

  it.each([
    ['visited since the merge', seed({}, { updated_at: '2026-11-22T10:02:00Z' })],
    ['folded into nothing', seed(null)],
    ['a person is asked already', seed({ merged_at: '2026-11-22T10:00:00Z' })],
    ['its bug is closed', seed({}, {}, { status: 'dismissed' })],
    ['folded into a batch of another repo', seed({ pr_url: 'https://github.com/acme/shop/pull/1217' })],
  ])('waits for its turn: %s', async (_name, db) => {
    expect((await sweep(db)).out.scanned).toBe(0)
  })
})

// ADR 0157: one step of the ci-sync pass.
describe('reconcileReleaseShips, one step', () => {
  const at = (n: number, repo = REPO) => ({ ...ATTEMPT, id: `fa-${n}`, pr_number: n, pr_url: `https://github.com/${repo}/pull/${n}`, commit_sha: null })
  const stamped = (queries: FakeQuery[]) => findQueries(queries, 'fix_attempts', 'update').filter((u) => Object.keys(u.payload as object).join() === 'updated_at').map((u) => u.filters.find((f) => f.args[0] === 'id')?.args[1])
  const run = (closed: unknown[], step: NonNullable<Parameters<typeof reconcileReleaseShips>[1]['step']>, budget = 60) => {
    const { db, queries } = scripted({ closed })
    const g = github()
    return reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: g.fetchImpl, budget, step }).then((out) => ({ out, queries, calls: g.calls }))
  }

  it('visits a few fixes of one repo and says that more is due', async () => {
    const { out, queries } = await run([at(1215), at(9, 'acme/shop'), at(1214), at(1215 + 1)], { visits: 2 })
    expect(stamped(queries)).toEqual(['fa-1215', 'fa-1214'])
    expect(out).toMatchObject({ scanned: 2, more: true })
    expect((await run([at(1215)], { visits: 2 })).out.more).toBeUndefined()
  })

  it('a visit whose reads ran out is not a visit: the first gets a step of its own, a later one the next', async () => {
    const first = await run([at(1214), at(1215)], { visits: 3 }, 1)
    expect(stamped(first.queries)).toEqual([])
    expect(first.out).toMatchObject({ alone: 'fa-1214', more: true })
    const need = (await run([at(1214)], { visits: 1 })).calls.length
    const later = await run([at(1214), at(1215)], { visits: 3 }, need + 1)
    expect(stamped(later.queries)).toEqual(['fa-1214'])
    expect(later.out.more).toBe(true)
    expect(later.out.alone).toBeUndefined()
  })

  it('alone and still not enough: it moves to the back, so it cannot block the others', async () => {
    const { out, queries } = await run([at(1214)], { visits: 1, only: 'fa-1214' }, 1)
    expect(findQueries(queries, 'fix_attempts', 'select').some((q) => q.filters.some((f) => f.method === 'eq' && f.args[1] === 'fa-1214'))).toBe(true)
    expect(stamped(queries)).toEqual(['fa-1214'])
    expect(out.alone).toBeUndefined()
  })

  it('an app whose GitHub quota is low keeps its place and does not stop another app', async () => {
    const { db, queries } = scripted({ closed: [at(1214), at(9, 'acme/shop')] })
    const g = github()
    const low = (async (url: string) => {
      const res = await (g.fetchImpl as (u: string) => Promise<Response>)(url)
      return url.includes('acme') ? res : new Response(await res.text(), { status: res.status, headers: { 'x-ratelimit-remaining': '1' } })
    }) as never
    const out = await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: low, step: { visits: 1 } })
    expect(stamped(queries)).toEqual(['fa-9'])
    expect(out).toMatchObject({ scanned: 1, skipped: 1 })
    expect(out.alone).toBeUndefined()
  })

  it('cut twice in a row: the first moves to the back unread', async () => {
    const { queries, calls } = await run([at(1214), at(1215)], { visits: 1, passOver: true })
    expect(calls).toEqual([])
    expect(stamped(queries)).toEqual(['fa-1214'])
  })
})

describe('shipScanMergedPr', () => {
  it('a merged release PR that undid the fix it carries promotes nothing', async () => {
    const { gh } = github({ patches: { 1214: FIX_PATCH } })
    expect(await shipScanMergedPr(scripted().db as never, gh, { repo: REPO, release: toPullFacts(RELEASE)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
  })

  it('a merged release PR promotes the closed fixes it lists and carries', async () => {
    const { db, queries } = scripted()
    const { gh } = github({ patches: LANDED })
    const n = await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts(RELEASE)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })
    expect(n).toBe(1)
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ label: 'Shipped in #1217' })
  })

  // SBC 2957ac2e / d3b01d56 (2026-12-05): fix #1403 closed, a person rewrote it in #1423 whose body lists
  // the report, or the report records it was folded into #1423. From 12-05 that shipped it with no content
  // check. R11 (lead, 2026-12-07): named on purpose ships it only with 90% of its lines; a rewrite waits.
  describe('a merged PR that names the report on purpose ships it with its content, never without', () => {
    const RID = '2957ac2e-0000-4000-8000-000000000001'
    const FIX3 = ['const session = openUpload(file)', 'await session.send(chunk)', 'return session.close()']
    const REWRITE = ['const s = uploads.start(file)', 'await s.push(chunk)', 'return s.finish()']
    const files = (ls: string[]) => [{ filename: 'src/upload.ts', patch: ['@@ -1 +1,4 @@', ...ls.map((l) => `+${l}`)].join('\n') }]
    const closedFix = { ...ATTEMPT, id: 'fa-1403', report_id: RID, commit_sha: 'c'.repeat(40), pr_url: `https://github.com/${REPO}/pull/1403`, pr_number: 1403, created_at: '2026-12-04T09:00:00Z' }
    const batch = (body: string | null) =>
      rawPull(1423, { merged_at: '2026-12-05T07:04:00Z', closed_at: '2026-12-05T07:04:00Z', created_at: '2026-12-05T05:00:00Z', title: 'fix(upload): one upload session per file (#1423)', body, head: { ref: 'fix/upload-session', sha: 'b'.repeat(40) } })
    let batchLines = FIX3
    const gh = () =>
      new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        if (u.pathname === `/repos/${REPO}/pulls/1403`) return json(rawPull(1403, { created_at: '2026-12-04T09:00:00Z', closed_at: '2026-12-05T06:00:00Z' }))
        if (u.pathname === `/repos/${REPO}/pulls/1423/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (u.pathname === `/repos/${REPO}/pulls/1403/files`) return json(files(FIX3))
        if (u.pathname === `/repos/${REPO}/pulls/1423/files`) return json(files(batchLines))
        return json({}, 404)
      }) as never, 'ghs_token', 40)
    beforeEach(() => {
      batchLines = FIX3
    })
    const fakeDb = (folded: unknown = null) =>
      createFakeDb((q: FakeQuery) => {
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) return { data: [closedFix] }
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: closedFix.id } }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') return { data: [{ id: RID, custom_metadata: folded ? { folded_into: folded } : {} }] }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: RID, status: 'fixing', reporter_token_hash: null, custom_metadata: folded ? { folded_into: folded } : {} } }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: RID } }
        return { data: null }
      })
    const scan = (db: unknown, body: string | null) =>
      shipScanMergedPr(db as never, gh(), { repo: REPO, release: toPullFacts(batch(body))!, projectIds: ['proj-1'], now: new Date('2026-12-05T07:05:00Z'), defaultBranch: 'master' })

    it('a "Mushi report: <id>" line (even beside "replaces #1403") ships it when its lines landed, not as-is', async () => {
      for (const [body, evidence] of [[`Real fix for the upload split.\n\nMushi report: ${RID}`, 'listed_content'], [`Replaces #1403.\n\nMushi report: ${RID}`, 'confirmed']] as const) {
        const { db, queries } = fakeDb()
        expect(await scan(db, body)).toBe(1)
        expect(findQueries(queries, 'fix_attempts', 'update')[0]!.payload).toMatchObject({ merged_via_pr_number: 1423, shipped_as_is: false })
        expect(findQueries(queries, 'fix_events', 'insert')[0]!.payload).toMatchObject({ label: 'Shipped in #1423', payload: { evidence } })
        expect(findQueries(queries, 'reports', 'update')[0]!.payload).toMatchObject({ status: 'fixed' })
      }
    })

    it('the report recorded as folded into the merged PR ships with it when its lines landed', async () => {
      const { db } = fakeDb({ pr_number: 1423, pr_url: `https://github.com/${REPO}/pull/1423`, from_pr_number: 1403, at: '2026-12-05T06:00:00Z' })
      expect(await scan(db, 'Upload fixes.')).toBe(1)
    })

    it('a rewritten fix waits for a person, however it is named', async () => {
      batchLines = REWRITE
      expect(await scan(fakeDb().db, `Replaces #1403.\n\nMushi report: ${RID}`)).toBe(0)
      expect(await scan(fakeDb().db, `Real fix.\n\nMushi report: ${RID}`)).toBe(0)
      const folded = { pr_number: 1423, pr_url: `https://github.com/${REPO}/pull/1423`, from_pr_number: 1403, at: '2026-12-05T06:00:00Z' }
      const { db, queries } = fakeDb(folded)
      expect(await scan(db, 'Upload fixes.')).toBe(0)
      // The batch merged without its lines: the report says so, and a person is asked (bug-state link_shipped).
      expect(findQueries(queries, 'reports', 'update').map((u) => u.payload)).toEqual([{ custom_metadata: { folded_into: { ...folded, merged_at: '2026-12-05T07:04:00Z' } } }])
      // Asked once: a second merge event (webhook redelivery, the close check) writes nothing more.
      const again = fakeDb({ ...folded, merged_at: '2026-12-05T07:04:00Z' })
      expect(await scan(again.db, 'Upload fixes.')).toBe(0)
      expect(findQueries(again.queries, 'reports', 'update')).toHaveLength(0)
    })

    it('a PR that names neither, or a fold into another PR, ships nothing', async () => {
      expect(await scan(fakeDb().db, 'Upload fixes.')).toBe(0)
      expect(await scan(fakeDb({ pr_number: 1499, pr_url: `https://github.com/${REPO}/pull/1499`, from_pr_number: 1403, at: '2026-12-05T06:00:00Z' }).db, 'Upload fixes.')).toBe(0)
    })
  })

  // R11 (2026-12-07): #1348 was folded into a batch whose body said "Closes #1348" and carried all
  // 11 of its lines, squashed. "Closes" read as "replaced", so neither path read the batch.
  describe('a merged PR that says it closes the fix ships it on 90% of its lines, not less', () => {
    const LINES = ['const a = shipped(1)', 'const b = shipped(2)', 'const c = shipped(3)', 'return a + b + c', 'log(a, b)', 'export const DONE = true']
    const filePatch = (ls: string[]) => [{ filename: 'src/thing.ts', patch: ['@@ -1 +1,9 @@', ...ls.map((l) => `+${l}`)].join('\n') }]
    const closing = rawPull(1350, { merged_at: '2026-11-23T10:00:00Z', closed_at: '2026-11-23T10:00:00Z', title: 'fix(console): tidy the list (#1350)', body: 'Closes #1214', head: { ref: 'fix/tidy', sha: 'd'.repeat(40) } })
    const gh = (batchLines: string[]) =>
      new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === base) return json({ default_branch: 'master' })
        if (u.pathname === `${base}/pulls`) return json([closing])
        if (u.pathname === `${base}/pulls/1214`) return json(rawPull(1214))
        if (u.pathname === `${base}/pulls/1214/files`) return json(filePatch(LINES))
        if (u.pathname === `${base}/pulls/1350/files`) return json(filePatch(batchLines))
        if (u.pathname === `${base}/pulls/1350/commits`) return json([{ sha: 'd'.repeat(40) }])
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)

    it('the sweep finds it by content', async () => {
      expect(await findReleaseForClosedFix(gh(LINES), REPO, toPullFacts(rawPull(1214))!, NOW)).toMatchObject({ evidence: 'content', release: { number: 1350 } })
      expect(await findReleaseForClosedFix(gh(LINES.slice(0, 3)), REPO, toPullFacts(rawPull(1214))!, NOW)).toBeNull()
    })

    it('the merged-PR webhook ships it by content', async () => {
      const { db } = scripted({ closed: [{ ...ATTEMPT, commit_sha: 'c'.repeat(40) }] })
      expect(await shipScanMergedPr(db as never, gh(LINES), { repo: REPO, release: toPullFacts(closing)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
      const { db: db2 } = scripted({ closed: [{ ...ATTEMPT, commit_sha: 'c'.repeat(40) }] })
      expect(await shipScanMergedPr(db2 as never, gh(LINES.slice(0, 3)), { repo: REPO, release: toPullFacts(closing)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
    })
  })

  // R11 (2026-12-07): glot #1354, hhtp #421 and yen-yen #683 merged first and their fix PRs closed
  // 2 s to 8 min later. The merged-PR webhook ran before the fold was recorded, so it skipped them,
  // and the close's own check never read the recorded fold. It now reads it as naming the batch;
  // the fix's content still decides (lead, R11).
  describe('the batch merged before the fix PR closed: the close check reads the recorded fold', () => {
    const RID = '21d9411e-0000-4000-8000-000000000001'
    const LINES = ['const a = folded(1)', 'const b = folded(2)', 'const c = folded(3)', 'return a + b + c', 'log(a, b)', 'export const FOLDED = true']
    const files = (ls: string[]) => [{ filename: 'src/fold.ts', patch: ['@@ -1 +1,7 @@', ...ls.map((l) => `+${l}`)].join('\n') }]
    let batchLines = LINES
    beforeEach(() => {
      batchLines = LINES
    })
    const fold = (n: number) => ({ folded_into: { pr_number: n, pr_url: `https://github.com/${REPO}/pull/${n}`, from_pr_number: 1348, at: '2026-12-04T07:04:10Z' } })
    const closedFix = { ...ATTEMPT, id: 'fa-1348', report_id: RID, commit_sha: 'c'.repeat(40), pr_url: `https://github.com/${REPO}/pull/1348`, pr_number: 1348, created_at: '2026-12-03T09:00:00Z' }
    const batch = (over: Record<string, unknown> = {}) =>
      rawPull(1354, { merged_at: '2026-12-04T07:04:00Z', closed_at: '2026-12-04T07:04:00Z', title: 'chore: tidy (#1354)', body: 'Reviewed fixes.', head: { ref: 'tidy', sha: 'b'.repeat(40) }, ...over })
    const gh = (b: unknown) =>
      new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === base) return json({ default_branch: 'master' })
        if (u.pathname === `${base}/pulls`) return json([b])
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { created_at: '2026-12-03T09:00:00Z', closed_at: '2026-12-04T07:04:08Z' }))
        if (u.pathname === `${base}/pulls/1354`) return json(b)
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (u.pathname === `${base}/pulls/1348/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/files`) return json(files(batchLines))
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)
    const fakeDb = (meta: Record<string, unknown>) =>
      createFakeDb((q: FakeQuery) => {
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: closedFix.id } }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'custom_metadata') return { data: { custom_metadata: meta } }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: RID, status: 'fixing', reporter_token_hash: null, custom_metadata: meta } }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: RID } }
        return { data: null }
      })
    const check = (db: unknown, b: unknown) => shipCheckClosedFix(db as never, gh(b), closedFix as never, { now: new Date('2026-12-04T07:05:00Z') })

    it('the report records the merged batch as its fold, and the fix landed', async () => {
      const { db, queries } = fakeDb(fold(1354))
      expect(await check(db, batch())).toMatchObject({ promoted: true, match: { evidence: 'content', release: { number: 1354 } } })
      expect(findQueries(queries, 'fix_attempts', 'update')[0]!.payload).toMatchObject({ merged_via_pr_number: 1354, shipped_as_is: false })
    })

    it('the batch body lists the report on a "Mushi report:" line, and the fix landed', async () => {
      const { db } = fakeDb({})
      expect(await check(db, batch({ body: `Batch.\n\nMushi report: ${RID}` }))).toMatchObject({ promoted: true, match: { release: { number: 1354 } } })
    })

    it('lines that could not be read say nothing: nobody is asked, the sweep reads them again', async () => {
      const { db, queries } = fakeDb(fold(1354))
      const unread = gh(batch())
      unread.addedLines = async () => null
      expect((await shipCheckClosedFix(db as never, unread, closedFix as never, { now: new Date('2026-12-04T07:05:00Z') })).match).toBeNull()
      expect(findQueries(queries, 'reports', 'update')).toEqual([])
    })

    it('a reworked fix waits for a person, even in its recorded fold', async () => {
      batchLines = ['something else entirely', 'and more', 'export const FOLDED = true']
      const { db, queries } = fakeDb(fold(1354))
      expect((await check(db, batch())).match).toBeNull()
      // Its recorded batch merged without its lines: noted, so the bug asks a person (bug-state link_shipped).
      expect(findQueries(queries, 'reports', 'update').map((u) => u.payload)).toEqual([{ custom_metadata: { folded_into: { ...fold(1354).folded_into, merged_at: '2026-12-04T07:04:00Z' } } }])
      expect((await check(fakeDb({}).db, batch({ body: `Batch.\n\nMushi report: ${RID}` }))).match).toBeNull()
    })

    // With every line in the batch: only the naming and the guards decide here.
    it('a fold into another PR, a batch that names nothing, or one merged before the fix opened ships nothing', async () => {
      expect((await check(fakeDb(fold(1499)).db, batch())).match).toBeNull()
      expect((await check(fakeDb({}).db, batch())).match).toBeNull()
      expect((await check(fakeDb(fold(1354)).db, batch({ merged_at: '2026-12-03T08:00:00Z' }))).match).toBeNull()
      expect((await check(fakeDb(fold(1354)).db, batch({ title: 'Revert "release: batch (#1354)"' }))).match).toBeNull()
    })
  })

  // R11 (lead, 2026-12-07): only a PR whose head is the same repo can ship a fix or hold its bug in
  // Fixing. A fork PR that carries someone's "Mushi report:" line, or even the fix's own commit, never does.
  describe('a fork PR never ships a fix', () => {
    const RID = '44444444-4444-4444-8444-444444444444'
    const FORK_HEAD = { ref: 'patch-1', sha: 'e'.repeat(40), repo: { full_name: 'someone/mushi-mushi' } }
    const SAME_BASE = { ref: 'master', repo: { full_name: REPO } }
    const forkRelease = rawPull(1217, { ...RELEASE, body: `Mushi report: ${RID}`, head: FORK_HEAD, base: SAME_BASE })
    const sameRelease = rawPull(1217, { ...RELEASE, body: `Mushi report: ${RID}`, head: { ...FORK_HEAD, repo: { full_name: REPO } }, base: SAME_BASE })
    const gh = (pulls: unknown[]) =>
      new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === base) return json({ default_branch: 'master' })
        if (u.pathname === `${base}/pulls` && u.searchParams.get('state') === 'open') return json(pulls.map((p) => ({ ...(p as object), state: 'open', merged_at: null })))
        if (u.pathname === `${base}/pulls`) return json(pulls)
        if (u.pathname === `${base}/pulls/1214`) return json(rawPull(1214))
        if (u.pathname === `${base}/pulls/1217/commits`) return json([{ sha: FIX_SHA }])
        if (/\/pulls\/\d+\/files$/.test(u.pathname)) return json([{ filename: 'src/a.ts', patch: FIX_PATCH }])
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)

    it('the close check: carrying the fix commit and its report line from a fork ships nothing', async () => {
      expect(await findReleaseForClosedFix(gh([forkRelease]), REPO, { ...toPullFacts(rawPull(1214))!, reportId: RID }, NOW)).toBeNull()
      expect(await findReleaseForClosedFix(gh([sameRelease]), REPO, { ...toPullFacts(rawPull(1214))!, reportId: RID }, NOW)).toMatchObject({ evidence: 'commit' })
    })

    it('the merged-PR webhook: a merged fork PR promotes nothing', async () => {
      expect(await shipScanMergedPr(scripted().db as never, gh([]), { repo: REPO, release: toPullFacts(forkRelease)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
      expect(await shipScanMergedPr(scripted().db as never, gh([]), { repo: REPO, release: toPullFacts(sameRelease)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
    })

    it('the fold finder: an open fork PR listing the report holds nothing in Fixing', async () => {
      const attempt = { report_id: RID, pr_url: `https://github.com/${REPO}/pull/1214`, pr_number: 1214, created_at: '2026-11-20T09:00:00Z' }
      expect(await findFoldingPr(gh([{ ...forkRelease, number: 1300 }]), attempt, NOW)).toBeNull()
      expect(await findFoldingPr(gh([{ ...sameRelease, number: 1300 }]), attempt, NOW)).toMatchObject({ number: 1300 })
    })

    it('a pull with no head repo (a deleted fork) counts as a fork; one with no repo facts at all does not', () => {
      expect(toPullFacts({ ...forkRelease, head: { ...FORK_HEAD, repo: null } })!.fromFork).toBe(true)
      expect(toPullFacts(forkRelease)!.fromFork).toBe(true)
      expect(toPullFacts(sameRelease)!.fromFork).toBe(false)
      expect(toPullFacts(RELEASE)!.fromFork).toBeFalsy()
    })
  })

  it('a revert or a PR into another branch promotes nothing', async () => {
    const { db } = scripted()
    const { gh } = github({ patches: LANDED })
    expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts({ ...RELEASE, title: 'Revert "release (#1214)"' })!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
    expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts({ ...RELEASE, base: { ref: 'develop' } })!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
  })
})
